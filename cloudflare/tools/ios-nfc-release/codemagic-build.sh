#!/usr/bin/env bash
# Separate, explicitly approved production candidate. This script only exports;
# Codemagic publishing uploads the single verified IPA to App Store Connect.
set -euo pipefail
umask 077

fail() { printf '%s\n' "$1" >&2; exit 1; }

[[ "$#" == 0 ]] || fail 'No command-line arguments allowed.'
[[ "${CM_REPO_SLUG:-}" == 'kimura-jane/kanatake-v2' &&
   "${CM_BRANCH:-}" == 'dot/nfc-ios-release-candidate' &&
   "${CM_TRIGGER_SOURCE:-}" == api &&
   "${CM_PULL_REQUEST:-false}" == false && -z "${CM_TAG:-}" ]] ||
  fail 'Start the explicitly approved production candidate manually on the reviewed branch.'
[[ "${NFC_PROD_ACTION:-}" == 'upload-to-app-store-connect-only' &&
   "${NFC_PROD_GROUPS_CHECKED:-}" == true ]] ||
  fail 'Explicit App Store Connect upload and tester auto-distribution approval are required.'
root="$(cd "${CM_BUILD_DIR:?Expected Codemagic checkout}" && pwd -P)"
cd "$root"
commit="$(git rev-parse HEAD)"
[[ "$commit" =~ ^[0-9a-f]{40}$ && "$commit" == "${CM_COMMIT:-}" &&
   "$commit" == "${NFC_PROD_APPROVED_COMMIT:-}" ]] ||
  fail 'Check out the exact reviewed commit and pin its full SHA before building.'
[[ -z "$(git status --porcelain --untracked-files=no)" ]] ||
  fail 'The checkout contains uncommitted tracked changes.'
branch_base='73ef98e772e58dccb51d7d1790af2bf91247e0ae'
git merge-base --is-ancestor "$branch_base" "$commit" ||
  fail 'The reviewed NFC base is missing (verify candidate history, not the staging branch).'

version="${NFC_PROD_RELEASE_VERSION:-}"
profile="${NFC_PROD_PROFILE_PATH:-}"
[[ "$profile" == /* && -f "$profile" ]] || fail 'Select the refreshed production App Store Connect profile.'
sdk="$(xcrun --sdk iphoneos --show-sdk-version)"
[[ "${sdk%%.*}" == 27 ]] || fail 'Expected iPhoneOS 27 SDK.'
guard() { python3 "$root/cloudflare/tools/ios-nfc-release/check-release.py" "$@"; }
guard inputs "$version"

work="$(mktemp -d "${TMPDIR:-/tmp}/kanatake-production.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT
record='6760612778'
bundle='com.kanatake.app'
app="$work/project"
fetch_200() {
  local status
  status=$(curl --silent --show-error --proto '=https' --max-time 15 \
    --dump-header "$3" --output "$2" --write-out '%{http_code}' -- "$1") ||
    fail 'Production link check failed; do not upload.'
  [[ "$status" == 200 ]] || fail 'Production link association or landing page is not HTTP 200; do not upload.'
}
security cms -D -i "$profile" -o "$work/selected.plist" 2>/dev/null ||
  fail 'Cannot decode the explicitly selected App Store Connect profile.'
guard profile "$work/selected.plist"

# Use the observed Apple origin fallback and verify both mappings. No redirect or cache bypass.
aasa_root='https://kimura-jane.github.io/apple-app-site-association'
fetch_200 "$aasa_root" "$work/aasa-origin.json" "$work/origin.headers"
guard aasa "$work/aasa-origin.json"
fetch_200 'https://app-site-association.cdn-apple.com/a/v1/kimura-jane.github.io' "$work/aasa-apple.json" "$work/apple.headers"
apple_source="$(guard apple-source "$work/apple.headers")"
guard aasa "$work/aasa-apple.json"
# If Apple switches to the standard path later, additionally require that exact origin file.
if [[ "$apple_source" != "$aasa_root" ]]; then
  fetch_200 "$apple_source" "$work/aasa-standard.json" "$work/standard.headers"
  guard aasa "$work/aasa-standard.json"
fi
fetch_200 'https://kimura-jane.github.io/kanatae-app/nfc/' "$work/landing.html" "$work/landing.headers"

app-store-connect apps list --bundle-id-identifier "$bundle" --strict-match-identifier --json \
  >"$work/app-record.json" 2>"$work/apple-read.log" ||
  fail 'Could not verify the production App Store Connect account and app.'
guard record "$work/app-record.json"
verify_asc_version() {
  app-store-connect apps app-store-versions "$record" --platform IOS --version-string "$version" --json \
    >"$work/app-version.json" 2>"$work/apple-read.log" ||
    fail 'Could not verify the release version in App Store Connect.'
  guard version "$work/app-version.json" "$version"
}
latest_asc_build() {
  app-store-connect get-latest-build-number "$record" --platform IOS --all-versions \
    2>"$work/apple-read.log" || fail 'Could not find the highest iOS build number across versions.'
}
verify_asc_version
latest="$(latest_asc_build)"
build="$(guard next "$latest")"

mkdir "$app"
git archive "$commit" -- www ios capacitor.config.json package.json package-lock.json |
  tar -xf - -C "$app"
(
  unset APP_STORE_CONNECT_PRIVATE_KEY APP_STORE_CONNECT_KEY_IDENTIFIER APP_STORE_CONNECT_ISSUER_ID NFC_PROD_PROFILE_PATH
  cd "$app"
  npm install --ignore-scripts --no-fund --no-audit
  ./node_modules/.bin/cap sync ios
)
guard project "$app"
cd "$app/ios/App"
xcode-project use-profiles --project App.xcodeproj --profile "$profile" --archive-method app-store \
  --custom-export-options='{"testFlightInternalTestingOnly":false,"manageAppVersionAndBuildNumber":false,"destination":"export","signingStyle":"manual"}' \
  --export-options-plist "$work/export.plist" >"$work/sign.log" 2>&1 ||
  fail 'Unable to pin the App Store Connect profile for archive/export.'
guard export "$work/export.plist" "$work/selected.plist"
xcode-project build-ipa --project App.xcodeproj --scheme App --config Release \
  --archive-xcargs "CURRENT_PROJECT_VERSION=$build MARKETING_VERSION=$version" \
  --export-options-plist "$work/export.plist" --archive-directory "$work/archive" --ipa-directory "$work/ipa" ||
  fail 'Archive/export did not finish; no IPA was published.'
set -- "$work"/ipa/*.ipa
[[ "$#" == 1 && -f "$1" ]] || fail 'Expected one locally exported IPA.'
ipa="$1"
mkdir "$work/unpacked"
ditto -x -k "$ipa" "$work/unpacked"
set -- "$work"/unpacked/Payload/*.app
[[ "$#" == 1 && -d "$1" ]] || fail 'Expected one production app in the IPA.'
codesign --verify --deep --strict "$1" 2>/dev/null || fail 'Exported IPA signature verification failed.'
codesign -d --entitlements :- "$1" >"$work/signed.plist" 2>/dev/null ||
  fail 'Could not inspect final signed IPA entitlements.'
security cms -D -i "$1/embedded.mobileprovision" -o "$work/embedded.plist" 2>/dev/null ||
  fail 'Could not inspect the profile actually embedded in the signed IPA.'
guard signed "$1" "$work/signed.plist" "$work/embedded.plist" "$work/selected.plist" "$version" "$build"
verify_asc_version
guard fresh "$(latest_asc_build)" "$build"

art="$root/.kanatake-nfc-production-artifacts"
[[ ! -e "$art" && ! -L "$art" ]] || fail 'Artifact directory must be empty and new.'
mkdir "$art"
# The IPA appears last, only after all checks and the receipt.
hash="$(shasum -a 256 "$ipa" | awk '{print $1}')"
[[ "$hash" =~ ^[0-9a-f]{64}$ ]] || fail 'Could not hash the verified IPA.'
printf '{"version":"%s","build":"%s","commit":"%s","sha256":"%s","mode":"App Store Connect upload only"}\n' \
  "$version" "$build" "$commit" "$hash" > "$art/build-receipt.json"
mv "$ipa" "$art/kanatake-production.ipa"
printf 'Verified %s (%s). Upload only; no automatic beta review or App Store review.\n' "$version" "$build"

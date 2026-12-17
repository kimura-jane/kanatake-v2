#!/usr/bin/env bash
set -euo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
dedicated=0
links=0
branch='dot/nfc-ios-testflight'
if [[ "$#" == 1 && "$1" == --dedicated-links ]]; then
  dedicated=1
  links=1
  branch='dot/nfc-ios-background-isolated-link'
elif [[ "$#" == 1 && "$1" == --dedicated ]]; then
  dedicated=1
  branch='dot/nfc-ios-staging-testflight'
elif [[ "$#" != 0 ]]; then
  fail 'Unknown internal TestFlight target.'
fi
[[ "${CM_REPO_SLUG:-}" == 'kimura-jane/kanatake-v2' &&
   "${CM_BRANCH:-}" == "$branch" &&
   "${CM_TRIGGER_SOURCE:-}" == api &&
   "${CM_PULL_REQUEST:-false}" == false && -z "${CM_TAG:-}" ]] ||
  fail 'Manually select the isolated internal TestFlight branch and workflow.'
if [[ "$links" == 1 ]]; then
  approved="${NFC_STAGE_LINKS_APPROVED:-}"
  groups_checked="${NFC_STAGE_TESTFLIGHT_AUTO_GROUPS_CHECKED:-}"
  profile="${NFC_STAGE_LINKS_PROFILE_PATH:-}"
  version='1.0.0'
elif [[ "$dedicated" == 1 ]]; then
  approved="${NFC_STAGE_TESTFLIGHT_APPROVED:-}"
  groups_checked="${NFC_STAGE_TESTFLIGHT_AUTO_GROUPS_CHECKED:-}"
  profile="${NFC_STAGE_TESTFLIGHT_PROFILE_PATH:-}"
  version='1.0.0'
else
  approved="${NFC_TESTFLIGHT_APPROVED:-}"
  groups_checked="${NFC_TESTFLIGHT_AUTO_GROUPS_CHECKED:-}"
  profile="${NFC_TESTFLIGHT_PROFILE_PATH:-}"
  version="${NFC_TESTFLIGHT_VERSION:-}"
fi
[[ "$approved" == true ]] || fail 'Internal TestFlight upload has not been explicitly enabled for this target.'
[[ "$groups_checked" == true ]] || fail 'Check for App Store Connect internal groups with automatic distribution before uploading.'
[[ -f "$profile" ]] || fail 'Select the dedicated NFC App Store provisioning profile reference.'
[[ "$version" =~ ^[1-9][0-9]{0,3}\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$ ]] ||
  fail 'Set the intended internal TestFlight marketing version (three numbers).'
root="$(cd "${CM_BUILD_DIR:?}" && pwd -P)"
cd "$root"
[[ "$(git rev-parse HEAD)" == "${CM_COMMIT:-}" ]] || fail 'Build revision mismatch.'
git merge-base --is-ancestor aa02f144036605c81020a158060ef751d6d346a6 HEAD ||
  fail 'Build from the reviewed NFC branch.'
sdk="$(xcrun --sdk iphoneos --show-sdk-version)"
[[ "${sdk%%.*}" == 27 ]] || fail 'Expected iPhoneOS 27 SDK.'
work="$(mktemp -d "${TMPDIR:-/tmp}/kanatake-nfc-tf.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT
tools="$root/cloudflare/tools/ios-nfc-staging"
guard() {
  if [[ "$links" == 1 ]]; then
    python3 "$tools/check-testflight.py" --dedicated-links "$@"
  elif [[ "$dedicated" == 1 ]]; then
    python3 "$tools/check-testflight.py" --dedicated "$@"
  else
    python3 "$tools/check-testflight.py" "$@"
  fi
}
app="$work/project"
scheme='KanatakeNFCStage'
security cms -D -i "$profile" -o "$work/profile.plist" 2>/dev/null ||
  fail 'Could not read the selected NFC App Store distribution profile.'
guard profile "$work/profile.plist"
if [[ "$dedicated" == 1 ]]; then
  app-store-connect apps list --bundle-id-identifier com.kanatake.app.nfcstaging \
    --strict-match-identifier --json >"$work/record.json" 2>"$work/asc.log" ||
    fail 'Could not look up the dedicated App Store Connect record; check integration access.'
  apple_id="$(python3 "$tools/check-testflight.py" dedicated-record "$work/record.json")"
  app-store-connect apps builds "$apple_id" --json >"$work/builds.json" 2>"$work/asc.log" ||
    fail 'Could not list builds for the dedicated App Store Connect record.'
  build="$(python3 "$tools/check-testflight.py" dedicated-next-build "$work/builds.json")"
else
  latest="$(app-store-connect get-latest-build-number 6760612778 --all-versions 2>"$work/asc.log")" ||
    fail 'Could not read the latest build number for the existing App Store Connect record.'
  [[ "$latest" =~ ^(0|[1-9][0-9]{0,14})$ ]] || fail 'Unexpected build number returned by App Store Connect.'
  build="$((latest + 1))"
fi
if [[ "$links" == 1 ]]; then
  node cloudflare/tools/prepare-nfc-ios-testflight.mjs "$app" --dedicated-links
elif [[ "$dedicated" == 1 ]]; then
  node cloudflare/tools/prepare-nfc-ios-testflight.mjs "$app" --dedicated
else
  node cloudflare/tools/prepare-nfc-ios-testflight.mjs "$app"
fi
(
  unset NFC_TESTFLIGHT_PROFILE_PATH NFC_STAGE_TESTFLIGHT_PROFILE_PATH NFC_STAGE_LINKS_PROFILE_PATH APP_STORE_CONNECT_PRIVATE_KEY APP_STORE_CONNECT_KEY_IDENTIFIER APP_STORE_CONNECT_ISSUER_ID
  cd "$app"
  npm install --ignore-scripts --no-fund --no-audit
  ./node_modules/.bin/cap sync ios
)
guard project "$app"
cd "$app/ios/App"
grep -q '504EC3031FED79650016851F /\* App \*/' App.xcodeproj/project.pbxproj || fail 'Unexpected target.'
mkdir -p App.xcodeproj/xcshareddata/xcschemes
cp "$tools/KanatakeNFCStage.xcscheme" App.xcodeproj/xcshareddata/xcschemes/
xcode-project use-profiles --project App.xcodeproj --profile "$profile" \
  --custom-export-options='{"testFlightInternalTestingOnly": true, "manageAppVersionAndBuildNumber": false}' \
  --export-options-plist "$work/export.plist" >"$work/sign.log" 2>&1 ||
  fail 'Could not configure the NFC-enabled App Store signing profile.'
guard export "$work/export.plist" "$work/profile.plist"
xcode-project build-ipa --project App.xcodeproj --scheme "$scheme" --config Release \
  --archive-xcargs "CURRENT_PROJECT_VERSION=$build MARKETING_VERSION=$version" \
  --export-options-plist "$work/export.plist" --archive-directory "$work/archive" --ipa-directory "$work/ipa" \
  >"$work/build.log" 2>&1 || fail 'The internal-only archive or export failed; nothing was uploaded.'
set -- "$work"/ipa/*.ipa
[[ "$#" == 1 && -f "$1" ]] || fail 'Expected exactly one IPA.'
ipa="$1"
mkdir "$work/unpacked"
ditto -x -k "$ipa" "$work/unpacked"
set -- "$work"/unpacked/Payload/*.app
[[ "$#" == 1 && -d "$1" ]] || fail 'Expected exactly one app.'
codesign --verify --deep --strict "$1" 2>/dev/null || fail 'Could not verify exported signature.'
codesign -d --entitlements :- "$1" >"$work/app-entitlements.plist" 2>/dev/null || fail 'Could not read app entitlements.'
security cms -D -i "$1/embedded.mobileprovision" -o "$work/embedded.plist" 2>/dev/null || fail 'Could not verify the embedded profile.'
guard signed "$1" "$work/app-entitlements.plist" "$work/embedded.plist" "$work/profile.plist" "$version" "$build"
art="$root/.kanatake-nfc-internal-artifacts"
[[ ! -e "$art" && ! -L "$art" ]] || fail 'Artifact directory must be new.'
mkdir "$art"
cp "$ipa" "$art/kanatake-nfc-internal-testflight.ipa"
printf 'Build %s (%s) verified for Apple Internal TestFlight upload only. No distribution to a group is automatic.\n' "$version" "$build"

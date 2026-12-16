#!/usr/bin/env bash
set -euo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ "${CM_REPO_SLUG:-}" == 'kimura-jane/kanatake-v2' &&
   "${CM_BRANCH:-}" == 'dot/nfc-ios-testflight' &&
   "${CM_TRIGGER_SOURCE:-}" == api &&
   "${CM_PULL_REQUEST:-false}" == false && -z "${CM_TAG:-}" ]] ||
  fail 'Manually select the isolated internal TestFlight branch and workflow.'
[[ "${NFC_TESTFLIGHT_APPROVED:-}" == true ]] || fail 'Internal TestFlight upload has not been explicitly enabled.'
[[ "${NFC_TESTFLIGHT_AUTO_GROUPS_CHECKED:-}" == true ]] || fail 'Check for App Store Connect internal groups with automatic distribution before uploading.'
profile="${NFC_TESTFLIGHT_PROFILE_PATH:-}"
[[ -f "$profile" ]] || fail 'Select the dedicated NFC App Store provisioning profile reference.'
version="${NFC_TESTFLIGHT_VERSION:-}"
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
app="$work/project"
scheme='KanatakeNFCStage'
security cms -D -i "$profile" -o "$work/profile.plist" 2>/dev/null ||
  fail 'Could not decode the opted-in production App ID NFC distribution profile.'
python3 "$tools/check-testflight.py" profile "$work/profile.plist"
latest="$(app-store-connect get-latest-build-number 6760612778 --all-versions 2>"$work/asc.log")" ||
  fail 'Could not read current build number for the existing App Store Connect record.'
[[ "$latest" =~ ^(0|[1-9][0-9]{0,14})$ ]] || fail 'Unexpected build number returned by App Store Connect.'
build="$((latest + 1))"
node cloudflare/tools/prepare-nfc-ios-testflight.mjs "$app"
(
  unset NFC_TESTFLIGHT_PROFILE_PATH APP_STORE_CONNECT_PRIVATE_KEY APP_STORE_CONNECT_KEY_IDENTIFIER APP_STORE_CONNECT_ISSUER_ID
  cd "$app"
  npm install --ignore-scripts --no-fund --no-audit
  ./node_modules/.bin/cap sync ios
)
python3 "$tools/check-testflight.py" project "$app"
cd "$app/ios/App"
grep -q '504EC3031FED79650016851F /\* App \*/' App.xcodeproj/project.pbxproj || fail 'Unexpected target.'
mkdir -p App.xcodeproj/xcshareddata/xcschemes
cp "$tools/KanatakeNFCStage.xcscheme" App.xcodeproj/xcshareddata/xcschemes/
xcode-project use-profiles --project App.xcodeproj --profile "$profile" \
  --custom-export-options='{"testFlightInternalTestingOnly": true, "manageAppVersionAndBuildNumber": false}' \
  --export-options-plist "$work/export.plist" >"$work/sign.log" 2>&1 ||
  fail 'Could not configure the NFC-enabled App Store signing profile.'
python3 "$tools/check-testflight.py" export "$work/export.plist" "$work/profile.plist"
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
python3 "$tools/check-testflight.py" signed "$1" "$work/app-entitlements.plist" "$work/embedded.plist" "$work/profile.plist" "$version" "$build"
art="$root/.kanatake-nfc-internal-artifacts"
[[ ! -e "$art" && ! -L "$art" ]] || fail 'Artifact directory must be new.'
mkdir "$art"
cp "$ipa" "$art/kanatake-nfc-internal-testflight.ipa"
printf 'Build %s (%s) verified for Apple Internal TestFlight upload only. No distribution to a group is automatic.\n' "$version" "$build"

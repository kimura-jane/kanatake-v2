#!/usr/bin/env bash
# Same entry point for both Codemagic workflows. Never runs the release project.
set -euo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }

MODE="${1:-}"
[[ "$MODE" == unsigned || "$MODE" == adhoc ]] || fail 'Select unsigned or adhoc.'
[[ "${CM_REPO_SLUG:-}" == 'kimura-jane/kanatake-v2' &&
   "${CM_BRANCH:-}" == 'dot/nfc-ios-reader' &&
   "${CM_TRIGGER_SOURCE:-}" == api &&
   "${CM_PULL_REQUEST:-false}" == false &&
   -z "${CM_TAG:-}" ]] || fail 'Use a manually started build for the NFC staging branch only.'

root="$(cd "${CM_BUILD_DIR:?}" && pwd -P)"
cd "$root"
[[ "$(git rev-parse HEAD)" == "${CM_COMMIT:-}" ]] || fail 'Builder checkout and commit do not match.'
git merge-base --is-ancestor d521db1cb4396a16017f7581315db8fecd07dbc0 HEAD ||
  fail 'Build this from the reviewed NFC staging branch.'
tools="$root/cloudflare/tools/ios-nfc-staging"
origin='https://kanatake-nfc-staging.la-kofu.workers.dev'
bundle='com.kanatake.app.nfcstaging'
scheme='KanatakeNFCStage'

if [[ "$MODE" == adhoc ]]; then
  [[ "${NFC_ADHOC_APPROVED:-}" == true ]] || fail 'One-device NFC Ad Hoc signing has not been confirmed.'
  [[ -n "${NFC_TEST_IPHONE_UDID:-}" && -f "${NFC_ADHOC_PROFILE_PATH:-}" ]] ||
    fail 'Register the intended iPhone and dedicated NFC Ad Hoc profile before signing.'
fi

scratch="$(mktemp -d "${TMPDIR:-/tmp}/kanatake-nfc.XXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
tmpProject="$scratch/project"
artifacts="$root/.kanatake-nfc-artifacts"
[[ ! -e "$artifacts" && ! -L "$artifacts" ]] || fail 'Artifact directory must be new.'
mkdir "$artifacts"

sdk="$(xcrun --sdk iphoneos --show-sdk-version)"
[[ "${sdk%%.*}" == 27 ]] || fail 'Expected the iPhoneOS 27 SDK.'
if [[ "$MODE" == adhoc ]]; then
  security cms -D -i "$NFC_ADHOC_PROFILE_PATH" -o "$scratch/profile.plist" 2>/dev/null ||
    fail 'Could not decode the dedicated provisioning profile.'
  python3 "$tools/check-signing.py" profile "$bundle" "$scratch/profile.plist"
fi

node cloudflare/tools/prepare-nfc-ios-staging.mjs "$tmpProject" "$origin" "$bundle"
(
  unset NFC_ADHOC_APPROVED NFC_TEST_IPHONE_UDID NFC_ADHOC_PROFILE_PATH
  cd "$tmpProject"
  npm install --ignore-scripts --no-fund --no-audit
  ./node_modules/.bin/cap sync ios
)
cd "$tmpProject/ios/App"
# The generator intentionally does not carry user schemes from the release project.
grep -q '504EC3031FED79650016851F /\* App \*/' App.xcodeproj/project.pbxproj ||
  fail 'The native target changed. Recheck the staging scheme.'
mkdir -p App.xcodeproj/xcshareddata/xcschemes
cp "$tools/KanatakeNFCStage.xcscheme" App.xcodeproj/xcshareddata/xcschemes/
python3 "$tools/check-signing.py" project "$bundle" "$tmpProject"

if [[ "$MODE" == unsigned ]]; then
  printf 'Compiling the unsigned staging app with iPhoneOS %s\n' "$sdk"
  xcodebuild -project App.xcodeproj -scheme "$scheme" -configuration Release \
    -destination 'generic/platform=iOS' -derivedDataPath "$scratch/unsigned" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build \
    >"$artifacts/unsigned-build.log" 2>&1 || fail 'Unsigned compile failed. See unsigned-build.log.'
  [[ -d "$scratch/unsigned/Build/Products/Release-iphoneos/App.app" ]] || fail 'No unsigned app was built.'
  exit 0
fi

# Verify the exact loaded profile before using it; never use any default profile search.
xcode-project use-profiles --project App.xcodeproj --profile "$NFC_ADHOC_PROFILE_PATH" \
  --export-options-plist "$scratch/export.plist" >"$scratch/sign.log" 2>&1 ||
  fail 'Could not configure the dedicated Ad Hoc signing. Check the profile and certificate references.'
python3 "$tools/check-signing.py" export "$bundle" "$scratch/export.plist" "$scratch/profile.plist"
xcode-project build-ipa --project App.xcodeproj --scheme "$scheme" --config Release \
  --export-options-plist "$scratch/export.plist" \
  --archive-directory "$scratch/archive" --ipa-directory "$scratch/ipa" \
  >"$scratch/build.log" 2>&1 ||
  fail 'Ad Hoc signing/export did not complete. Confirm the unsigned build and dedicated signing setup.'
set -- "$scratch"/ipa/*.ipa
[[ "$#" == 1 && -f "$1" ]] || fail 'Exactly one private IPA expected.'
ipa="$1"
mkdir "$scratch/extracted"
ditto -x -k "$ipa" "$scratch/extracted" || fail 'Could not inspect the generated IPA.'
set -- "$scratch"/extracted/Payload/*.app
[[ "$#" == 1 && -d "$1" ]] || fail 'Expected a single app in the private IPA.'
app="$1"
codesign --verify --deep --strict "$app" 2>/dev/null || fail 'The exported app signature could not be verified.'
codesign -d --entitlements :- "$app" >"$scratch/signed-entitlements.plist" 2>/dev/null ||
  fail 'Cannot verify the exported NFC app entitlement.'
security cms -D -i "$app/embedded.mobileprovision" -o "$scratch/embedded.plist" 2>/dev/null ||
  fail 'Cannot verify the embedded Ad Hoc provisioning profile.'
python3 "$tools/check-signing.py" signed "$bundle" "$app" "$scratch/signed-entitlements.plist" "$scratch/profile.plist" "$scratch/embedded.plist"
cp "$ipa" "$artifacts/kanatake-nfc-staging.ipa"
printf '%s\n' 'Verified the private, one-device NFC staging IPA. Not uploaded to TestFlight or App Store.'

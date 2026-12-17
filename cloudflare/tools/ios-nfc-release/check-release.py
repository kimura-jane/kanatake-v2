"""Fail-closed verification for the single normal App Store Connect export."""
import datetime as dt
import json
import os
from pathlib import Path
import plistlib
import re
import sys

BUNDLE = "com.kanatake.app"
APPLE_ID = "6760612778"
TAG = "com.apple.developer.nfc.readersession.formats"
AD = "com.apple.developer.associated-domains"
DOMAIN = "applinks:kimura-jane.github.io"
PUBLIC_PATH = "/kanatae-app/nfc/"
STAGING_APP_ID = "749U79F98B.com.kanatake.app.nfcstaging"
ORIGIN = "https://kimura-jane.github.io"
AASA_ROOT = ORIGIN + "/apple-app-site-association"
AASA_WELL_KNOWN = ORIGIN + "/.well-known/apple-app-site-association"
TEAM = "com.apple.developer.team-identifier"
APP_ID = "application-identifier"
APS = "aps-environment"
VER = re.compile(r"[1-9]\d{0,3}\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})", re.ASCII)
IDENT = re.compile(r"[A-Z0-9]{10}", re.ASCII)
BUILD = re.compile(r"(?:0|[1-9]\d{0,13})", re.ASCII)


class Rejected(ValueError):
    pass


def require(ok, reason):
    if not ok:
        raise Rejected(reason)


def plist(path):
    with Path(path).open("rb") as f:
        return plistlib.load(f)


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def approved_id(prefix):
    require(isinstance(prefix, str) and IDENT.fullmatch(prefix),
            "Supply the exact independently confirmed production App ID prefix.")
    return f"{prefix}.{BUNDLE}"


def profile(p, prefix, *, now=None):
    expected = approved_id(prefix)
    require("iOS" in p.get("Platform", []), "Expected an iOS provisioning profile.")
    require("ProvisionedDevices" not in p and not p.get("ProvisionsAllDevices"),
            "An App Store Connect profile is required; not development, Ad Hoc, or enterprise.")
    expires = p.get("ExpirationDate")
    now = now or dt.datetime.now(dt.timezone.utc)
    require(isinstance(expires, dt.datetime) and expires.replace(
        tzinfo=expires.tzinfo or dt.timezone.utc) > now,
        "The selected App Store Connect profile expired or has no valid expiration.")
    ent = p.get("Entitlements", {})
    teams = p.get("TeamIdentifier")
    require(isinstance(teams, list) and len(teams) == 1 and isinstance(teams[0], str)
            and IDENT.fullmatch(teams[0]) and ent.get(TEAM) == teams[0],
            "Missing or inconsistent Apple distribution team.")
    require(p.get("ApplicationIdentifierPrefix") == [prefix] and ent.get(APP_ID) == expected
            and isinstance(p.get("UUID"), str) and isinstance(p.get("Name"), str)
            and bool(p["UUID"] and p["Name"]),
            "The profile is not the exact production App ID (prefix + bundle).")
    require(ent.get("beta-reports-active") is True and ent.get("get-task-allow", False) is False,
            "The profile does not support App Store Connect distribution.")
    require(ent.get(APS) == "production", "The profile must preserve production APNs.")
    require(isinstance(ent.get(TAG), list) and "TAG" in ent[TAG],
            "The profile does not grant NFC Tag Reading (TAG).")
    allowed = ent.get(AD)
    require(allowed == "*" or (isinstance(allowed, list) and (DOMAIN in allowed or "*" in allowed)),
            "The profile does not grant the production Associated Domain.")
    return ent


def records(content, kind):
    require(isinstance(content, list) and len(content) == 1,
            "Expected exactly one matching App Store Connect record.")
    item = content[0]
    require(isinstance(item, dict) and item.get("type") == kind
            and isinstance(item.get("attributes"), dict),
            "App Store Connect returned an unexpected record type.")
    return item


def verify_record(content):
    app = records(content, "apps")
    require(app.get("id") == APPLE_ID and app["attributes"].get("bundleId") == BUNDLE,
            "App Store Connect matched an unexpected app; refusing the build.")


def verify_version(content, version):
    require(isinstance(version, str) and VER.fullmatch(version),
            "Supply the owner-confirmed three-part release version.")
    attrs = records(content, "appStoreVersions")["attributes"]
    require(attrs.get("versionString") == version and attrs.get("platform") == "IOS"
            and attrs.get("appVersionState", attrs.get("appStoreState")) == "PREPARE_FOR_SUBMISSION",
            "Create or verify the matching iOS Prepare for Submission version; no fallback version.")


def verify_aasa(content, prefix):
    expected = {
        approved_id(prefix): PUBLIC_PATH,
        STAGING_APP_ID: PUBLIC_PATH + "staging/",
    }
    require(isinstance(content.get("applinks", {}).get("details"), list),
            "Expected the exact production and staging AASA associations.")
    parts = content["applinks"]["details"]
    require(len(parts) == len(expected) and all(
        parts.count({"appIDs": [ident], "components": [{"/": path}]}) == 1
        for ident, path in expected.items()),
        "AASA must preserve exactly the production and staging app IDs and NFC paths.")


def verify_apple_source(headers):
    # Curl captures both proxy and origin response blocks. Read the final block only.
    out = []
    for line in headers.splitlines():
        if line.startswith("HTTP/"):
            out = []
        elif line.lower().startswith("apple-from:"):
            out.append(line.partition(":")[2].strip())
    require(len(out) == 1 and out[0] in (AASA_ROOT, AASA_WELL_KNOWN),
            "Apple CDN did not fetch from an approved exact URL on the production host.")
    return out[0]


def verify_export(options, p, prefix):
    profile(p, prefix)
    require(options.get("method") in ("app-store", "app-store-connect")
            and options.get("destination", "export") == "export"
            and options.get("signingStyle") == "manual"
            and options.get("testFlightInternalTestingOnly") is False
            and options.get("manageAppVersionAndBuildNumber") is False,
            "Expected the ordinary manually signed App Store Connect export; not Internal Only.")
    mapping = options.get("provisioningProfiles")
    require(options.get("teamID") == p["TeamIdentifier"][0] and isinstance(mapping, dict)
            and set(mapping) == {BUNDLE} and mapping[BUNDLE] in (p["UUID"], p["Name"]),
            "Export configuration does not pin the expected production signing profile.")


def verify_assets(app):
    cfg = read_json(app / "capacitor.config.json")
    require(cfg.get("appId") == BUNDLE and cfg.get("appName") == "kanatake"
            and cfg.get("loggingBehavior") == "none" and "server" not in cfg
            and {"PreferencesPlugin", "PushNotificationsPlugin"} <= set(cfg.get("packageClassList", [])),
            "Wrong app, storage origin, or missing Preferences/Push bridge.")
    surface = app / "public"
    html = (surface / "index.html").read_text(encoding="utf-8")
    visit = (surface / "visit-nfc.js").read_text(encoding="utf-8")
    queue = (surface / "checkin-offline.js").read_text(encoding="utf-8")
    ui = (surface / "app.js").read_text(encoding="utf-8")
    require("visit-nfc.js" in html and "checkin-offline.js" in html and
            all(marker in visit for marker in ("backgroundReadReady", "takeBackgroundRead", "ackBackgroundRead", PUBLIC_PATH)) and
            "kanatake_pending_checkins_v1" in queue and "kanatake_device_id" in ui,
            "Expected the approved production NFC and existing loyalty storage assets.")
    require("kanatake-nfc-staging" not in "".join((html, visit, queue, ui))
            and "nfc/staging/" not in visit, "Staging assets are not eligible for this export.")
    private = plist(app / "PrivacyInfo.xcprivacy")
    reason = {x["NSPrivacyAccessedAPIType"]: x["NSPrivacyAccessedAPITypeReasons"]
              for x in private.get("NSPrivacyAccessedAPITypes", [])}
    require(reason.get("NSPrivacyAccessedAPICategoryUserDefaults") == ["CA92.1"]
            and reason.get("NSPrivacyAccessedAPICategorySystemBootTime") == ["35F9.1"]
            and private.get("NSPrivacyTracking") is False, "Missing production privacy declarations.")


def verify_project(root):
    app = root / "ios/App/App"
    ent = plist(app / "App.entitlements")
    require(ent.get(APS) in ("development", "production")
            and ent.get(TAG) == ["TAG"] and ent.get(AD) == [DOMAIN],
            "Source app entitlements are not the expected Push, NFC and Associated Domains.")
    pbx = (app.parent / "App.xcodeproj/project.pbxproj").read_text(encoding="utf-8")
    require(re.findall(r"PRODUCT_BUNDLE_IDENTIFIER\s*=\s*([^;\s]+)\s*;", pbx) == [BUNDLE, BUNDLE]
            and "KanatakeNfcPlugin.swift in Sources" in pbx and "PrivacyInfo.xcprivacy in Resources" in pbx,
            "The source project is not the reviewed production candidate.")
    native = (app / "KanatakeNfcPlugin.swift").read_text(encoding="utf-8")
    require(PUBLIC_PATH in native and "activity.ndefMessagePayload.records" in native,
            "Production background reader is missing.")
    verify_assets(app)


def verify_signed(app, signature, embedded, expected, prefix, version, build):
    selected = profile(expected, prefix)
    profile(embedded, prefix)
    require(embedded["UUID"] == expected["UUID"],
            "The IPA did not embed the exact selected App Store profile.")
    require(signature.get(APP_ID) == selected[APP_ID] and signature.get(TEAM) == selected[TEAM]
            and signature.get(APS) == "production" and signature.get(TAG) == ["TAG"]
            and signature.get(AD) == [DOMAIN] and signature.get("get-task-allow", False) is False,
            "The signed IPA has incorrect app identity, Push, NFC, domains, or debug permissions.")
    info = plist(app / "Info.plist")
    require(info.get("CFBundleIdentifier") == BUNDLE and info.get("CFBundleVersion") == build
            and info.get("CFBundleShortVersionString") == version
            and isinstance(info.get("NFCReaderUsageDescription"), str)
            and isinstance(info.get("NSCameraUsageDescription"), str),
            "Signed metadata mismatch: bundle, version, build, NFC, or QR camera description.")
    verify_assets(app)


def highest(raw):
    require(BUILD.fullmatch(raw), "Apple returned an unexpected highest build number; no guess.")
    return int(raw)


def main():
    action, *args = sys.argv[1:]
    prefix = os.environ.get("NFC_PROD_APP_ID_PREFIX")
    if action == "inputs":
        approved_id(prefix)
        require(VER.fullmatch(args[0]), "Supply the confirmed ascending App Store version as x.y.z.")
    elif action == "record":
        verify_record(read_json(args[0]))
    elif action == "version":
        verify_version(read_json(args[0]), args[1])
    elif action == "apple-source":
        print(verify_apple_source(Path(args[0]).read_text(encoding="utf-8")))
        return
    elif action == "aasa":
        verify_aasa(read_json(args[0]), prefix)
    elif action == "profile":
        profile(plist(args[0]), prefix)
    elif action == "project":
        verify_project(Path(args[0]))
    elif action == "export":
        verify_export(plist(args[0]), plist(args[1]), prefix)
    elif action == "signed":
        app, signature, embedded, expected, version, build = args
        verify_signed(Path(app), plist(signature), plist(embedded), plist(expected), prefix, version, build)
    elif action == "next":
        next_id = str(highest(args[0]) + 1)
        highest(next_id)
        print(next_id)
        return
    elif action == "fresh":
        require(highest(args[0]) < highest(args[1]), "Another upload took this build number; do not upload the IPA.")
    else:
        raise Rejected("Unknown production release check.")
    print(f"Production NFC gate passed: {action}")


if __name__ == "__main__":
    try:
        main()
    except Rejected as e:
        sys.exit(str(e))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError):
        sys.exit("Missing or unexpected production release metadata; no artifact marked for upload.")

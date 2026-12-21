"""Pure local checks; fixture metadata only. No signing credentials or network."""
from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path
import unittest

script = Path(__file__).parents[1] / "tools/ios-nfc-release/check-release.py"
spec = importlib.util.spec_from_file_location("release", script)
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)

PREFIX = "FIXTURE001"
TEAM = "TEAMFAKE01"
APPID = PREFIX + "." + guard.BUNDLE
PROFILE = {"Platform": ["iOS"], "UUID": "fake-uuid", "Name": "Fixture",
           "ExpirationDate": datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(days=2),
           "ApplicationIdentifierPrefix": [PREFIX], "TeamIdentifier": [TEAM],
           "Entitlements": {guard.APS: "production", "beta-reports-active": True, "get-task-allow": False,
                            guard.APP_ID: APPID, guard.TEAM: TEAM, guard.AD: ["*"], guard.TAG: ["TAG", "NDEF"]}}
EXPORT = {"method": "app-store-connect", "destination": "export", "signingStyle": "manual",
          "teamID": TEAM, "testFlightInternalTestingOnly": False, "manageAppVersionAndBuildNumber": False,
          "provisioningProfiles": {guard.BUNDLE: PROFILE["UUID"]}}
R = guard.Rejected


class GuardTest(unittest.TestCase):
    def test_app_record(self):
        obj = [{"type": "apps", "id": guard.APPLE_ID, "attributes": {"bundleId": guard.BUNDLE}}]
        guard.verify_record(obj)
        with self.assertRaises(R):
            guard.verify_record(obj + obj)
        for key, value in [("id", "123"), ("attributes", {"bundleId": guard.BUNDLE + ".nfcstaging"})]:
            with self.subTest(key=key), self.assertRaises(R):
                guard.verify_record([{**obj[0], key: value}])

    def test_version_train_exact_draft(self):
        expected = "12.4.1"
        attrs = {"versionString": expected, "appStoreState": "PREPARE_FOR_SUBMISSION", "platform": "IOS"}
        part = {"type": "appStoreVersions", "attributes": attrs}
        guard.verify_version([part], expected)
        for change in [{"versionString": "1.4.1"}, {"platform": "MAC_OS"}, {"appStoreState": "READY_FOR_SALE"},
                       {"appStoreState": "IN_REVIEW"}, {"appVersionState": "WAITING_FOR_REVIEW"}]:
            with self.subTest(change=change), self.assertRaises(R):
                guard.verify_version([{**part, "attributes": {**attrs, **change}}], expected)
        for bad in ["", "1.4", "01.0.0", "0.0.0", "１.２.３", '1.4.1"']:
            with self.subTest(bad=bad), self.assertRaises(R):
                guard.verify_version([part], bad)

    def test_association_requires_canonical_production_route(self):
        def wrap(*items):
            return {"applinks": {"details": list(items)}}
        ok = {"appIDs": [APPID], "components": [{"/": guard.PUBLIC_PATH}]}
        staging = {"appIDs": [guard.STAGING_APP_ID], "components": [{"/": guard.PUBLIC_PATH + "staging/"}]}
        guard.verify_aasa(wrap(ok, staging), PREFIX)
        for item in [staging, {**ok, "components": [{"/": "*"}]}, {**ok, "appIDs": [TEAM + "." + guard.BUNDLE]},
                     {**ok, "components": [{"/": guard.PUBLIC_PATH, "exclude": True}]}]:
            with self.subTest(item=item), self.assertRaises(R):
                guard.verify_aasa(wrap(staging, item), PREFIX)
        for records in [(ok,), (staging,), (ok, ok), (ok, staging, ok)]:
            with self.subTest(records=records), self.assertRaises(R):
                guard.verify_aasa(wrap(*records), PREFIX)

    def test_apple_source_must_be_exact_same_host(self):
        for expected in (guard.AASA_ROOT, guard.AASA_WELL_KNOWN):
            self.assertEqual(guard.verify_apple_source(
                "HTTP/1.1 200 Connection established\r\n\r\nHTTP/2 200\r\nApple-From: " + expected + "\r\n"), expected)
        for rejected in (guard.AASA_ROOT + "?override=1", guard.AASA_ROOT + "/", "https://different.invalid/apple-app-site-association", ""):
            with self.subTest(origin=rejected), self.assertRaises(R):
                guard.verify_apple_source("HTTP/2 200\nApple-From: " + rejected)
        with self.assertRaises(R):
            guard.verify_apple_source("HTTP/2 200\napple-from: " + guard.AASA_ROOT + "\napple-from: " + guard.AASA_WELL_KNOWN)

    def test_profile_platform_distribution_and_expiry(self):
        # Team ID and application identifier prefix need not be equal.
        self.assertNotEqual(PREFIX, TEAM)
        guard.profile(PROFILE, PREFIX)
        for change in [{"Platform": ["macOS"]}, {"ProvisionedDevices": ["fake"]},
                       {"ProvisionsAllDevices": True}, {"ExpirationDate": datetime(2011, 1, 1)},
                       {"ApplicationIdentifierPrefix": ["WRONGPRFX1"]}, {"TeamIdentifier": ["WRONGTEAM1"]}]:
            with self.subTest(change=change), self.assertRaises(R):
                guard.profile({**PROFILE, **change}, PREFIX)

    def test_profile_entitlements_deny_missing_or_wrong(self):
        ent = PROFILE["Entitlements"]
        for change in [{guard.APP_ID: PREFIX + ".*"}, {guard.APP_ID: guard.STAGING_APP_ID},
                       {guard.TEAM: PREFIX}, {guard.APS: "development"}, {guard.TAG: ["NDEF"]},
                       {guard.AD: ["applinks:elsewhere.invalid"]}, {"beta-reports-active": False},
                       {"get-task-allow": True}]:
            with self.subTest(change=change), self.assertRaises(R):
                guard.profile({**PROFILE, "Entitlements": {**ent, **change}}, PREFIX)

    def test_export_must_be_ordinary_app_store(self):
        guard.verify_export(EXPORT, PROFILE, PREFIX)
        for change in [{"testFlightInternalTestingOnly": True}, {"testFlightInternalTestingOnly": None},
                       {"manageAppVersionAndBuildNumber": True}, {"destination": "upload"}, {"method": "ad-hoc"},
                       {"signingStyle": "automatic"}, {"teamID": PREFIX},
                       {"provisioningProfiles": {guard.BUNDLE: "Other profile"}}]:
            with self.subTest(change=change), self.assertRaises(R):
                guard.verify_export({**EXPORT, **change}, PROFILE, PREFIX)

    def test_build_number_no_guess(self):
        self.assertEqual(guard.highest("17") + 1, 18)
        self.assertEqual(guard.highest("0"), 0)
        for invalid in ["", "None", "10.1", "19\n20", " 9", "01", "-1", "９"]:
            with self.subTest(invalid=invalid), self.assertRaises(R):
                guard.highest(invalid)


if __name__ == "__main__":
    unittest.main()

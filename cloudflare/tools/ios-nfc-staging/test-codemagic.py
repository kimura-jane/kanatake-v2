#!/usr/bin/env python3
"""Local guard checks: Python stdlib only; no Xcode, credentials or network."""
from datetime import datetime, timedelta, timezone
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('check_signing', HERE / 'check-signing.py')
checks = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(checks)
TEST_DEVICE = '00000000-0000000000000001'


class Safeguards(unittest.TestCase):
    def setUp(self):
        self.profile = {
            'Platform': ['iOS'], 'Name': 'test-profile', 'UUID': 'test-uuid',
            'ProvisionedDevices': [TEST_DEVICE],
            'ExpirationDate': datetime.now(timezone.utc) + timedelta(days=1),
            'TeamIdentifier': ['TESTTEAM01'], 'ApplicationIdentifierPrefix': ['TESTTEAM01'],
            'Entitlements': {'get-task-allow': False, checks.TAG: ['TAG'],
                             'com.apple.developer.team-identifier': 'TESTTEAM01',
                             'application-identifier': 'TESTTEAM01.' + checks.BUNDLE}}
        self.exp = {'method': 'release-testing', 'destination': 'export', 'teamID': 'TESTTEAM01',
                    'provisioningProfiles': {checks.BUNDLE: 'test-uuid'}}

    def test_valid_single_device_profile_and_export(self):
        checks.verify_profile(self.profile, TEST_DEVICE)
        checks.verify_export(self.exp, self.profile)

    def test_accept_apple_multi_platform_profile_with_ios(self):
        for platforms in (['iOS', 'xrOS', 'visionOS'], ['watchOS', 'iOS', 'tvOS', 'iPadOS']):
            with self.subTest(platforms=platforms):
                profile = {**self.profile, 'Platform': platforms}
                checks.verify_profile(profile, TEST_DEVICE)
                checks.verify_export(self.exp, profile)

    def test_reject_incompatible_platform_and_redact_unknown_metadata(self):
        marker = 'never-include-this-in-a-build-log'
        for platforms in (None, 'iOS', {'iOS': True}, [], ['iPadOS'], ['xrOS', 'visionOS'],
                          ['macOS'], ['iOS', None], ['iOS', marker]):
            with self.subTest(platforms=platforms):
                with self.assertRaisesRegex(checks.VerificationError, 'Expected an iOS Ad Hoc profile') as e:
                    checks.verify_profile({**self.profile, 'Platform': platforms}, TEST_DEVICE)
                self.assertNotIn(marker, str(e.exception))

    def test_ios_compatibility_does_not_waive_signing_checks(self):
        profile = {**self.profile, 'Platform': ['iOS', 'xrOS']}
        with self.assertRaises(checks.VerificationError):
            checks.verify_profile(profile, '00000000-0000000000000002')
        with self.assertRaises(checks.VerificationError):
            checks.verify_profile({**profile, 'Entitlements': {**profile['Entitlements'], checks.TAG: []}}, TEST_DEVICE)
        with self.assertRaises(checks.VerificationError):
            checks.verify_export({**self.exp, 'method': 'app-store-connect'}, profile)

    def test_reject_profile_with_wrong_or_additional_device(self):
        for devices in ([], ['00000000-0000000000000002'], [TEST_DEVICE, TEST_DEVICE]):
            with self.subTest(devices=devices), self.assertRaises(checks.VerificationError):
                checks.verify_profile({**self.profile, 'ProvisionedDevices': devices}, TEST_DEVICE)

    def test_reject_expired_enterprise_development_or_production_profile(self):
        modified = [
            {'ExpirationDate': datetime.now(timezone.utc) - timedelta(days=1)}, {'ProvisionsAllDevices': True},
            {'Entitlements': {**self.profile['Entitlements'], 'get-task-allow': True}},
            {'Entitlements': {**self.profile['Entitlements'], 'application-identifier': 'TESTTEAM01.com.kanatake.app'}},
            {'Entitlements': {**self.profile['Entitlements'], checks.TAG: []}},
            {'Entitlements': {**self.profile['Entitlements'], 'aps-environment': 'production'}}]
        for fields in modified:
            with self.subTest(new_fields=list(fields)), self.assertRaises(checks.VerificationError):
                checks.verify_profile({**self.profile, **fields}, TEST_DEVICE)

    def test_refuse_store_upload_or_other_profile(self):
        for fields in ({'method': 'app-store-connect'}, {'destination': 'upload'}, {'teamID': 'WRONGTEAM'},
                       {'provisioningProfiles': {checks.BUNDLE: 'other'}}):
            with self.subTest(new_fields=list(fields)), self.assertRaises(checks.VerificationError):
                checks.verify_export({**self.exp, **fields}, self.profile)

    def test_shared_scheme_builds_only_the_native_app_target(self):
        root = ET.parse(HERE / 'KanatakeNFCStage.xcscheme')
        ref, = root.findall('.//BuildableReference')
        self.assertEqual(ref.get('BlueprintIdentifier'), '504EC3031FED79650016851F')
        self.assertEqual(ref.get('BuildableName'), 'App.app')

    def test_reject_non_staging_branch_webhook_pr_and_tag_before_build(self):
        with TemporaryDirectory() as tmp:
            allowed = {'CM_REPO_SLUG': 'kimura-jane/kanatake-v2', 'CM_BRANCH': 'dot/nfc-ios-reader',
                       'CM_TRIGGER_SOURCE': 'api', 'CM_PULL_REQUEST': 'false', 'CM_BUILD_DIR': tmp}
            for override in ({'CM_REPO_SLUG': 'other/repo'}, {'CM_BRANCH': 'main'}, {'CM_TRIGGER_SOURCE': 'webhook'},
                             {'CM_TRIGGER_SOURCE': 'schedule'}, {'CM_PULL_REQUEST': 'true'}, {'CM_TAG': 'test'}):
                with self.subTest(override=override):
                    result = subprocess.run(['bash', str(HERE / 'codemagic-build.sh'), 'unsigned'],
                                            env={'PATH': os.environ['PATH'], **allowed, **override},
                                            capture_output=True, text=True, check=False)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn('manually started build for the NFC staging branch only', result.stderr)
                    self.assertEqual(list(Path(tmp).iterdir()), [])


if __name__ == '__main__':
    unittest.main()

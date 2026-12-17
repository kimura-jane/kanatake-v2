#!/usr/bin/env python3
import importlib.util
from datetime import datetime, timedelta, timezone
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
path = Path(__file__).resolve().with_name('check-testflight.py')
spec = importlib.util.spec_from_file_location('guard',path)
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


class Gates(unittest.TestCase):
    def setUp(self):
        self.ent = {'application-identifier':'TESTTEAM01.'+guard.BUNDLE,
                    'com.apple.developer.team-identifier':'TESTTEAM01',
                    'get-task-allow':False,'beta-reports-active':True,
                    guard.TAG:['TAG'],'aps-environment':'production'}
        self.profile = {'Platform':['iOS','xrOS'],'Entitlements':self.ent,
                        'TeamIdentifier':['TESTTEAM01'],'ApplicationIdentifierPrefix':['TESTTEAM01'],
                        'ExpirationDate': datetime.now(timezone.utc) + timedelta(days=1),
                        'Name':'mock-appstore','UUID':'mock-profile'}
        self.options = {'testFlightInternalTestingOnly':True, 'method':'app-store',
                        'teamID':'TESTTEAM01','provisioningProfiles':{guard.BUNDLE:'mock-appstore'}}

    def test_positive_internal_export(self):
        guard.verify_export(self.options,self.profile)

    def test_no_ad_hoc_non_ios_missing_nfc_or_other_app(self):
        for p in ({'ProvisionedDevices':['fixture']},{'Platform':['xrOS']},
                  {'Entitlements':{**self.ent,guard.TAG:[]}},
                  {'Entitlements':{**self.ent,'application-identifier':'TESTTEAM01.other'}},
                  {'Entitlements':{**self.ent,'beta-reports-active':False}}):
            with self.subTest(keys=list(p)), self.assertRaises(guard.Rejected):
                guard.verify_profile({**self.profile,**p})

    def test_dedicated_record_must_match_exact_identifier(self):
        stage = {'id':'6831234567','type':'apps','attributes':{'bundleId':guard.DEDICATED['bundle']}}
        self.assertEqual(guard.verify_staging_record([stage]), stage['id'])
        for records in ([], [stage, stage], {**stage}, [{**stage,'id':'6760612778'}],
                        [{**stage,'attributes':{'bundleId':'com.kanatake.app'}}],
                        [{**stage,'attributes':{'bundleId':guard.DEDICATED['bundle']+'.suffix'}}]):
            with self.subTest(records=records), self.assertRaises(guard.Rejected):
                guard.verify_staging_record(records)

    def test_dedicated_build_numbers_start_at_one_and_fail_closed(self):
        def build(v):
            return {'type':'builds','attributes':{'version':v}}
        self.assertEqual(guard.next_staging_build([]),1)
        self.assertEqual(guard.next_staging_build([build('3'),build('10'),build('1')]),11)
        for records in ({}, [build('1.0.1')], [build(' 2')], [build(2)], [build(None)], [{'type':'apps'}]):
            with self.subTest(records=records), self.assertRaises(guard.Rejected):
                guard.next_staging_build(records)

    def test_dedicated_signing_cannot_use_production_identity(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/'fake.plist'
            script = Path(__file__).resolve().with_name('check-testflight.py')
            def verify(bundle):
                mock = {**self.profile,'Entitlements':{**self.ent,'application-identifier':'TESTTEAM01.'+bundle}}
                mock['ExpirationDate'] = mock['ExpirationDate'].replace(tzinfo=None)
                path.write_bytes(plistlib.dumps(mock))
                return subprocess.run([sys.executable,script,'--dedicated','profile',path],
                                      text=True,capture_output=True)
            for bundle in ('com.kanatake.app','other.app','com.kanatake.app.nfcstaging.suffix'):
                self.assertNotEqual(verify(bundle).returncode,0)
            self.assertEqual(verify(guard.DEDICATED['bundle']).returncode,0)

    def test_link_capability_requires_nfc_and_the_reviewed_app_identifier(self):
        with patch.object(guard,'LINKS',True), patch.object(guard,'BUNDLE',guard.DEDICATED['bundle']):
            ent = {**self.ent,'application-identifier':guard.PROFILE_PREFIX+'.'+guard.BUNDLE,
                   guard.DOMAIN_KEY:['*']}
            profile = {**self.profile, 'ApplicationIdentifierPrefix':[guard.PROFILE_PREFIX], 'Entitlements':ent}
            for domains in ('*', ['*'], [guard.DOMAIN]):
                with self.subTest(domains=domains):
                    guard.verify_profile({**profile,'Entitlements':{**ent,guard.DOMAIN_KEY:domains}})
            self.assertEqual(guard.expected_app_entitlements(),{guard.TAG:['TAG'],guard.DOMAIN_KEY:[guard.DOMAIN]})
            for rights in ({guard.DOMAIN_KEY:None},{guard.DOMAIN_KEY:[]},{guard.DOMAIN_KEY:'applinks:other.invalid'},
                           {guard.DOMAIN_KEY:['applinks:other.invalid']},{guard.DOMAIN_KEY:['applinks:kimura-jane.github.io']},
                           {guard.DOMAIN_KEY:['applinks:kanatake-nfc-staging.la-kofu.workers.dev']},
                           {guard.DOMAIN_KEY:['*',1]},
                           {guard.TAG:[]},{'application-identifier':guard.PROFILE_PREFIX+'.com.kanatake.app'}):
                with self.subTest(rights=rights), self.assertRaises(guard.Rejected):
                    guard.verify_profile({**profile,'Entitlements':{**ent,**rights}})
            with self.assertRaises(guard.Rejected):
                guard.verify_profile({**profile,'ApplicationIdentifierPrefix':['TESTTEAM01'],
                    'Entitlements':{**ent,'application-identifier':'TESTTEAM01.'+guard.BUNDLE}})


    def test_links_signed_claim_is_exact_not_profile_wildcard(self):
        with patch.object(guard,'LINKS',True), patch.object(guard,'BUNDLE',guard.DEDICATED['bundle']):
            signing = {**self.ent,
                       'application-identifier':guard.PROFILE_PREFIX+'.'+guard.BUNDLE}
            profile = {**self.profile,'ApplicationIdentifierPrefix':[guard.PROFILE_PREFIX],
                       'Entitlements':{**signing,guard.DOMAIN_KEY:'*'}}
            info = {'CFBundleIdentifier':guard.BUNDLE,'CFBundleDisplayName':guard.NAME,
                    'CFBundleVersion':'1','CFBundleShortVersionString':'1.0.0'}
            app_ent = {k:v for k,v in signing.items() if k != 'aps-environment'}
            with patch.object(guard,'plist',return_value=info), patch.object(guard,'verify_assets'):
                guard.verify_signed('.', {**app_ent,guard.DOMAIN_KEY:[guard.DOMAIN]},
                                    profile,profile,'1.0.0','1')
                for domains in (None, '*', ['*'], [guard.DOMAIN,'applinks:other.invalid']):
                    with self.subTest(domains=domains), self.assertRaises(guard.Rejected):
                        guard.verify_signed('.', {**app_ent,guard.DOMAIN_KEY:domains},
                                            profile,profile,'1.0.0','1')

    def test_privacy_reason_for_uptime_is_exact_and_links_only(self):
        category = 'NSPrivacyAccessedAPIType'
        reasons = 'NSPrivacyAccessedAPITypeReasons'
        apis = 'NSPrivacyAccessedAPITypes'
        tracking = 'NSPrivacyTracking'
        prefs = {category:'NSPrivacyAccessedAPICategoryUserDefaults',reasons:['CA92.1']}
        boot = {category:'NSPrivacyAccessedAPICategorySystemBootTime',reasons:['35F9.1']}
        manual = {tracking:False,apis:[prefs]}
        background = {tracking:False,apis:[prefs,boot]}
        guard.verify_privacy_manifest(manual)
        with self.assertRaises(guard.Rejected):
            guard.verify_privacy_manifest(background)
        with patch.object(guard,'LINKS',True):
            guard.verify_privacy_manifest(background)
            for privacy in (manual, {tracking:True,apis:[prefs,boot]},
                            {tracking:False,apis:[prefs,{**boot,reasons:['8FFB.1']}]},
                            {tracking:False,apis:[prefs,{**boot,reasons:['35F9.1','8FFB.1']}]}):
                with self.subTest(privacy=privacy), self.assertRaises(guard.Rejected):
                    guard.verify_privacy_manifest(privacy)

    def test_no_standard_export_upload_destination_or_untrusted_profile(self):
        for opt in ({'testFlightInternalTestingOnly':False},{'testFlightInternalTestingOnly':'true'},
                    {'destination':'upload'},{'method':'ad-hoc'},{'teamID':'WRONGTEAM0'},
                    {'provisioningProfiles':{guard.BUNDLE:'different'}}):
            with self.subTest(opt=opt), self.assertRaises(guard.Rejected):
                guard.verify_export({**self.options,**opt},self.profile)


if __name__=='__main__':
    unittest.main()

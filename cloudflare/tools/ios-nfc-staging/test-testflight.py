#!/usr/bin/env python3
import importlib.util
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys
import unittest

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

    def test_no_standard_export_upload_destination_or_untrusted_profile(self):
        for opt in ({'testFlightInternalTestingOnly':False},{'testFlightInternalTestingOnly':'true'},
                    {'destination':'upload'},{'method':'ad-hoc'},{'teamID':'WRONGTEAM0'},
                    {'provisioningProfiles':{guard.BUNDLE:'different'}}):
            with self.subTest(opt=opt), self.assertRaises(guard.Rejected):
                guard.verify_export({**self.options,**opt},self.profile)


if __name__=='__main__':
    unittest.main()

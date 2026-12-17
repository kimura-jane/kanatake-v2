"""Fail-closed gates for the owner-approved staging-only TestFlight lane."""
from datetime import datetime, timezone
from pathlib import Path
import json
import os
import plistlib
import re
import sys

BUNDLE = 'com.kanatake.app'
STAGE = 'https://kanatake-nfc-staging.la-kofu.workers.dev'
TAG = 'com.apple.developer.nfc.readersession.formats'
PREFS = 'KanatakeNfcInternalTestFlightV1'
SCHEME = 'kanatake-nfc-internal'
NAME = 'かなたけNFC検証'


DEDICATED = {'bundle':'com.kanatake.app.nfcstaging', 'preferences':'KanatakeNfcStagingTestFlightV1'}
LINKS = False
DOMAIN_KEY = 'com.apple.developer.associated-domains'
DOMAIN = 'applinks:kanatake-nfc-links-staging.la-kofu.workers.dev'
PROFILE_PREFIX = '749U79F98B'


def expected_app_entitlements():
    return {TAG:['TAG'], **({DOMAIN_KEY:[DOMAIN]} if LINKS else {})}


class Rejected(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise Rejected(message)


def plist(path):
    with Path(path).open('rb') as source:
        return plistlib.load(source)


def verify_staging_record(records):
    require(isinstance(records, list) and len(records) == 1,
            'The App Store Connect integration must see exactly one NFC staging app.')
    record = records[0]
    require(isinstance(record, dict) and record.get('type') == 'apps'
            and (record.get('attributes') or {}).get('bundleId') == DEDICATED['bundle']
            and isinstance(record.get('id'), str) and re.fullmatch(r'[1-9][0-9]{5,14}', record['id'])
            and record['id'] != '6760612778',
            'App Store Connect returned an unexpected target; no build or upload is permitted.')
    return record['id']


def next_staging_build(records):
    require(isinstance(records, list), 'Apple did not return a valid staging build list.')
    versions = []
    for record in records:
        require(isinstance(record, dict) and record.get('type') == 'builds',
                'Apple returned an unexpected staging build record.')
        v = (record.get('attributes') or {}).get('version')
        require(isinstance(v, str) and re.fullmatch(r'[1-9][0-9]{0,13}', v),
                'Apple returned a nonnumeric staging build number; select the next number after review.')
        versions.append(int(v))
    return max(versions, default=0) + 1


def verify_profile(profile):
    platforms = profile.get('Platform')
    require(isinstance(platforms, list) and 'iOS' in platforms, 'The uploaded profile must support iOS.')
    require('ProvisionedDevices' not in profile and not profile.get('ProvisionsAllDevices'),
            'An App Store distribution profile is required; an Ad Hoc, development, or enterprise profile is not accepted.')
    exp = profile.get('ExpirationDate')
    require(isinstance(exp, datetime) and exp.replace(tzinfo=exp.tzinfo or timezone.utc) > datetime.now(timezone.utc),
            'The App Store profile is expired or incomplete.')
    ent = profile.get('Entitlements') or {}
    require(ent.get('beta-reports-active') is True and ent.get('get-task-allow') is not True,
            'Expected a non-debug App Store distribution profile.')
    teams = profile.get('TeamIdentifier') or []
    prefix = profile.get('ApplicationIdentifierPrefix') or []
    require(len(teams) == len(prefix) == 1 and ent.get('application-identifier') == prefix[0] + '.' + BUNDLE and
            ent.get('com.apple.developer.team-identifier') == teams[0] and bool(profile.get('Name')) and bool(profile.get('UUID')),
            'App Store profile does not match the selected Kanatake App ID.')
    require('TAG' in (ent.get(TAG) or []),
            'The App Store profile does not grant NFC Tag Reading. Nothing was exported or uploaded.')
    if LINKS:
        require(prefix == [PROFILE_PREFIX],
                'Associated Domains profile does not match the reviewed staging app identifier.')
        domains = ent.get(DOMAIN_KEY)
        # Apple profiles can encode this allowlist as a single "*" wildcard.
        # The signed app must still claim exactly [DOMAIN] in verify_signed().
        require(domains == '*' or (
                    isinstance(domains, list) and all(isinstance(item, str) for item in domains)
                    and (DOMAIN in domains or '*' in domains)),
                'The dedicated App Store profile does not grant Associated Domains.')
    return ent


def verify_export(options, profile):
    verify_profile(profile)
    require(options.get('testFlightInternalTestingOnly') is True,
            'Apple TestFlight Internal Only export is required.')
    require(options.get('method') in ('app-store', 'app-store-connect') and options.get('destination', 'export') == 'export',
            'A local App Store-format IPA export is required.')
    require(options.get('teamID') == profile['TeamIdentifier'][0],
            'Export and profile team mismatch.')
    mapping = options.get('provisioningProfiles') or {}
    require(set(mapping) == {BUNDLE} and mapping.get(BUNDLE) in (profile['Name'], profile['UUID']),
            'Export must use only the confirmed Kanatake App Store profile.')


def verify_assets(app):
    cfg = json.loads((app / 'capacitor.config.json').read_text(encoding='utf-8'))
    require(cfg.get('appId') == BUNDLE and cfg.get('appName') == NAME and
            cfg.get('packageClassList') == ['PreferencesPlugin'] and cfg.get('loggingBehavior') == 'none' and
            cfg.get('server') == {'hostname': 'localhost', 'iosScheme': SCHEME} and
            cfg.get('cordova') == {'accessOrigins':[STAGE]},
            'Unsafe app identity, bridge or local WebView settings.')
    pub = app / 'public'
    names = ['checkin-offline.js', 'cordova.js', 'cordova_plugins.js', 'index.html', 'stage.js', 'visit-nfc.js']
    require(sorted(p.name for p in pub.iterdir()) == names, 'Only NFC staging assets may be bundled.')
    for name in names:
        text = (pub / name).read_text(encoding='utf-8')
        if name.startswith('cordova'):
            require(not text.strip(), 'Unexpected Cordova plugin code.')
        else:
            require(STAGE in text and not re.search(r'kanatake-api\.|kanatae-push\.|PushNotifications|kanatake_pending_checkins_v1|kanatake_visit_policy_v1|kanatake_device_id', text),
                    'Production host, notification or storage code found in bundled assets.')
    index = (pub / 'index.html').read_text(encoding='utf-8')
    require("default-src 'none'; script-src 'self'; connect-src "+STAGE in index,
            'The NFC page lacks the staging-only Content Security Policy.')
    js = (pub / 'stage.js').read_text(encoding='utf-8')
    require(PREFS in js and js.index('await prefs.configure') < js.index('prefs?.get') and
            not re.search(r'\.(?:clear|remove|migrate|removeOld)\(',js),
            'The app does not isolate Preferences before touching local storage.')
    verify_privacy_manifest(plist(app / 'PrivacyInfo.xcprivacy'))


def verify_privacy_manifest(privacy):
    reasons = [{'NSPrivacyAccessedAPIType':'NSPrivacyAccessedAPICategoryUserDefaults',
                'NSPrivacyAccessedAPITypeReasons':['CA92.1']}]
    if LINKS:
        reasons.append({'NSPrivacyAccessedAPIType':'NSPrivacyAccessedAPICategorySystemBootTime',
                        'NSPrivacyAccessedAPITypeReasons':['35F9.1']})
    require(privacy.get('NSPrivacyTracking') is False and privacy.get('NSPrivacyAccessedAPITypes') == reasons,
            'Expected the exact bundled privacy reasons for the selected staging target.')


def verify_project(root):
    ios = Path(root) / 'ios/App'
    app = ios / 'App'
    pbx = (ios / 'App.xcodeproj/project.pbxproj').read_text(encoding='utf-8')
    require(re.findall(r'PRODUCT_BUNDLE_IDENTIFIER\s*=\s*([^;\s]+)\s*;', pbx) == [BUNDLE, BUNDLE],
            'Unexpected native project bundle.')
    require(plist(app / 'App.entitlements') == expected_app_entitlements(), 'Unexpected stage app capability.')
    for file in ('AppDelegate.swift','SceneDelegate.swift'):
        text = (app / file).read_text(encoding='utf-8')
        require('registerForRemoteNotifications(' not in text and 'applicationIconBadgeNumber' not in text,
                'No app badge or push registration is permitted in this build.')
    verify_assets(app)


def verify_signed(app, ent, embedded, expected, version, build):
    app = Path(app)
    trusted = verify_profile(expected)
    verify_profile(embedded)
    require(embedded['UUID'] == expected['UUID'], 'A different profile was embedded.')
    require(ent.get(TAG) == ['TAG'] and ent.get('get-task-allow') is not True and
            (ent.get(DOMAIN_KEY) == [DOMAIN] if LINKS else DOMAIN_KEY not in ent) and
            not any(k in ent for k in ('aps-environment','com.apple.security.application-groups','com.apple.developer.icloud-container-identifiers')) and
            all(ent.get(k) == trusted.get(k) for k in ('application-identifier','com.apple.developer.team-identifier')),
            'The signed binary has unexpected rights or cannot perform NFC.')
    info = plist(app / 'Info.plist')
    require(info.get('CFBundleIdentifier') == BUNDLE and info.get('CFBundleDisplayName') == NAME and
            info.get('CFBundleVersion') == build and info.get('CFBundleShortVersionString') == version,
            'The signed binary does not match the internal build target.')
    verify_assets(app)


if __name__ == '__main__':
    try:
        action, *args = sys.argv[1:]
        if action == 'dedicated-record' and len(args) == 1:
            print(verify_staging_record(json.loads(Path(args[0]).read_text(encoding='utf-8'))))
            sys.exit(0)
        if action == 'dedicated-next-build' and len(args) == 1:
            print(next_staging_build(json.loads(Path(args[0]).read_text(encoding='utf-8'))))
            sys.exit(0)
        if action in ('--dedicated','--dedicated-links'):
            LINKS = action == '--dedicated-links'
            BUNDLE, PREFS = DEDICATED['bundle'], DEDICATED['preferences']
            action, *args = args
        if action == 'profile':
            verify_profile(plist(*args))
        elif action == 'project':
            verify_project(*args)
        elif action == 'export':
            verify_export(*(plist(p) for p in args))
        elif action == 'signed' and len(args)==6:
            app, ent, embedded, expected, version, build = args
            verify_signed(app,plist(ent),plist(embedded),plist(expected),version,build)
        else:
            raise Rejected('Unknown internal TestFlight verification step.')
        print('TestFlight staging gate passed: ' + action)
    except Rejected as e:
        sys.exit(str(e))
    except Exception:
        sys.exit('Missing or invalid signing metadata; no artifact published.')

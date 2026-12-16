#!/usr/bin/env python3
"""Verify only staging files and signed metadata. Never print keys or device IDs."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import plistlib
import re
import sys

BUNDLE = 'com.kanatake.app.nfcstaging'
ORIGIN = 'https://kanatake-nfc-staging.la-kofu.workers.dev'
TAG = 'com.apple.developer.nfc.readersession.formats'
UDID = re.compile(r'(?:[a-f0-9]{40}|[a-f0-9]{8}-[a-f0-9]{16})', re.I)


class VerificationError(ValueError):
    pass


def require(is_valid, error):
    if not is_valid:
        raise VerificationError(error)


def read_plist(path):
    with Path(path).open('rb') as source:
        return plistlib.load(source)


def uid(value):
    require(isinstance(value, str) and UDID.fullmatch(value), 'The expected iPhone device ID was not configured.')
    return value.lower()


def verify_profile(p, device):
    platforms = p.get('Platform')
    # Apple profiles may cover iOS and additional platforms (for example, xrOS).
    # Require literal iOS; another platform, including iPadOS alone, is not enough.
    known = frozenset(('iOS', 'iPadOS', 'tvOS', 'watchOS', 'xrOS', 'visionOS', 'macOS', 'OSX'))
    entries = platforms if isinstance(platforms, list) else []
    recognized = sorted({entry for entry in entries if isinstance(entry, str) and entry in known})
    valid = 'iOS' in recognized and all(isinstance(entry, str) and entry in known for entry in entries)
    if not valid:
        profile_shape = 'missing' if platforms is None else 'array' if isinstance(platforms, list) else 'non-array'
        reported = ','.join(recognized) or 'none'
        raise VerificationError(f'Expected an iOS Ad Hoc profile (Platform: {profile_shape}; recognized: {reported}).')
    require(bool(p.get('UUID')) and bool(p.get('Name')), 'Missing profile metadata.')
    require(p.get('ProvisionsAllDevices') is not True, 'All-device profiles are not allowed.')
    devices = p.get('ProvisionedDevices')
    require(isinstance(devices, list) and len(devices) == 1 and uid(devices[0]) == uid(device),
            'Profile must include only the confirmed test iPhone.')
    exp = p.get('ExpirationDate')
    require(isinstance(exp, datetime), 'Profile expiry could not be verified.')
    require(exp.replace(tzinfo=exp.tzinfo or timezone.utc) > datetime.now(timezone.utc), 'The profile has expired.')
    ent = p.get('Entitlements') or {}
    require(ent.get('get-task-allow') is False and ent.get('beta-reports-active') is not True,
            'A development/App Store profile cannot be used for this Ad Hoc build.')
    teams = p.get('TeamIdentifier') or []
    prefixes = p.get('ApplicationIdentifierPrefix') or []
    require(len(teams) == 1 and ent.get('com.apple.developer.team-identifier') == teams[0] and
            len(prefixes) == 1 and ent.get('application-identifier') == prefixes[0] + '.' + BUNDLE,
            'Profile must match the dedicated app ID exactly.')
    require('TAG' in (ent.get(TAG) or []), 'NFC Tag Reading entitlement missing from the profile.')
    require('aps-environment' not in ent, 'Push is not allowed in the NFC staging profile.')
    return ent


def verify_export(options, profile):
    require(options.get('method') in ('ad-hoc', 'release-testing') and options.get('destination', 'export') == 'export',
            'Xcode export must be local Ad Hoc only.')
    mapping = options.get('provisioningProfiles') or {}
    require(set(mapping) == {BUNDLE} and mapping[BUNDLE] in (profile['Name'], profile['UUID']),
            'Export is not using the single dedicated provisioning profile.')
    require(options.get('teamID') == profile['TeamIdentifier'][0], 'Provisioning and export teams do not match.')


def verify_package(app):
    app = Path(app)
    info = read_plist(app / 'Info.plist')
    require(info.get('CFBundleIdentifier') == BUNDLE and info.get('CFBundleDisplayName') == 'かなたけ検証',
            'Exported app is not the dedicated NFC staging app.')
    verify_assets(app)


def verify_assets(app):
    conf = json.loads((app / 'capacitor.config.json').read_text(encoding='utf-8'))
    require(conf.get('appId') == BUNDLE and conf.get('packageClassList') == ['PreferencesPlugin'] and
            'server' not in conf and conf.get('loggingBehavior') == 'none',
            'Generated Capacitor settings do not match the staging app.')
    paths = sorted(p.name for p in (app / 'public').iterdir())
    require(paths == ['checkin-offline.js', 'cordova.js', 'cordova_plugins.js', 'index.html', 'stage.js', 'visit-nfc.js'],
            'The staging app contains unexpected bundled Web assets.')
    for name in paths:
        body = (app / 'public' / name).read_text(encoding='utf-8')
        if name.startswith('cordova'):
            require(not body.strip(), 'Unexpected Cordova code was bundled.')
        else:
            require(ORIGIN in body and not re.search(r'kanatake-api\.|kanatae-push\.|PushNotifications', body),
                    'Unexpected host or production bridge was bundled.')


def verify_project(root):
    root = Path(root)
    project = root / 'ios/App'
    pbx = (project / 'App.xcodeproj/project.pbxproj').read_text(encoding='utf-8')
    require(re.findall(r'PRODUCT_BUNDLE_IDENTIFIER\s*=\s*([^;\s]+)\s*;', pbx) == [BUNDLE, BUNDLE],
            'All targets in the generated project must use the separate bundle ID.')
    app = project / 'App'
    require(read_plist(app / 'App.entitlements') == {TAG: ['TAG']}, 'The generated app has unexpected capabilities.')
    require('registerForRemoteNotifications(' not in (app / 'AppDelegate.swift').read_text(encoding='utf-8'),
            'Push registration is forbidden in staging.')
    verify_assets(app)


def main(action, bundle, *args):
    require(bundle == BUNDLE, 'Only the dedicated NFC staging bundle is allowed.')
    if action == 'project' and len(args) == 1:
        verify_project(*args)
    elif action == 'profile' and len(args) == 1:
        verify_profile(read_plist(args[0]), os.environ.get('NFC_TEST_IPHONE_UDID'))
    elif action == 'export' and len(args) == 2:
        verify_export(read_plist(args[0]), read_plist(args[1]))
    elif action == 'signed' and len(args) == 4:
        app, signed, expected, embedded = args
        verify_package(app)
        expected, embedded = read_plist(expected), read_plist(embedded)
        ent = verify_profile(embedded, os.environ.get('NFC_TEST_IPHONE_UDID'))
        require(embedded['UUID'] == expected['UUID'], 'The IPA contains a different provisioning profile.')
        signed = read_plist(signed)
        require(signed.get(TAG) == ['TAG'] and signed.get('get-task-allow') is not True and
                not any(k in signed for k in ('aps-environment', 'com.apple.developer.associated-domains', 'beta-reports-active')) and
                all(signed.get(k) == ent.get(k) for k in ('application-identifier', 'com.apple.developer.team-identifier')),
                'The signed app entitlements do not match the private NFC test app.')
    else:
        raise VerificationError('Unexpected verification command.')
    print(f'Passed NFC staging {action} check.')


if __name__ == '__main__':
    try:
        main(*sys.argv[1:])
    except VerificationError as error:
        sys.exit(str(error))
    except Exception:
        sys.exit('Unexpected or missing iOS metadata. No signed artifact was released.')

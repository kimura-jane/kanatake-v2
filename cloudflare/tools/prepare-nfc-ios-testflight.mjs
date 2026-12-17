// Generate the isolated NFC payload for one of two explicit, internal-only distribution targets.
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dedicated = process.argv.length === 4 && process.argv[3] === '--dedicated';
const approval = dedicated ? 'NFC_STAGE_TESTFLIGHT_APPROVED' : 'NFC_TESTFLIGHT_APPROVED';
if ((!dedicated && process.argv.length !== 3) || process.env[approval] !== 'true')
  throw Error('The selected internal TestFlight opt-in is required.');
const out = resolve(process.argv[2]);
const scratchBundle = 'com.kanatake.app.nfcstaging';
const bundle = dedicated ? scratchBundle : 'com.kanatake.app';
const prefsGroup = dedicated ? 'KanatakeNfcStagingTestFlightV1' : 'KanatakeNfcInternalTestFlightV1';
const stage = 'https://kanatake-nfc-staging.la-kofu.workers.dev';
execFileSync(process.execPath, [fileURLToPath(new URL('./prepare-nfc-ios-staging.mjs', import.meta.url)),
  out, stage, scratchBundle], {stdio:'inherit'});
const app = 'ios/App/App';
const xcode = 'ios/App/App.xcodeproj/project.pbxproj';
const read = p => readFile(join(out,p),'utf8');
const write = (p,s) => writeFile(join(out,p),s);
async function change(p, old, val, count=1) {
  const content = await read(p);
  if (content.split(old).length !== count + 1) throw Error('Review changed source before TestFlight: '+p);
  await write(p,content.replaceAll(old,val));
}
const config = JSON.parse(await read('capacitor.config.json'));
if (config.appId !== scratchBundle || config.server || config.webDir !== 'www') throw Error('Unexpected generated Capacitor config');
config.appId = bundle;
config.appName = 'かなたけNFC検証';
config.server = {hostname:'localhost',iosScheme:'kanatake-nfc-internal'};
await write('capacitor.config.json', JSON.stringify(config,null,2)+'\n');
await change(xcode,'PRODUCT_BUNDLE_IDENTIFIER = '+scratchBundle+';','PRODUCT_BUNDLE_IDENTIFIER = '+bundle+';',2);
await change(app+'/Info.plist','<string>かなたけ検証</string>','<string>かなたけNFC検証</string>');
await change(app+'/AppDelegate.swift',
  '    // アプリがフォアグラウンドに来たらバッジ①を消す\n    func applicationDidBecomeActive(_ application: UIApplication) {\n        application.applicationIconBadgeNumber = 0\n    }\n\n','');
await change(app+'/SceneDelegate.swift',
  "    func sceneDidBecomeActive(_ scene: UIScene) {\n        // Preserve the app's existing foreground badge-clearing behavior.\n        UIApplication.shared.applicationIconBadgeNumber = 0\n    }\n\n",'');
await change('www/stage.js','  const key = \'kanatake_stage_device_v1\';',[
  "  if (!window.Capacitor?.isNativePlatform?.() || typeof prefs?.configure !== 'function')",
  "    throw Error('Native staging storage is unavailable');",
  `  await prefs.configure({group:'${prefsGroup}'});`,
  "  const key = 'kanatake_stage_device_v1';"
].join('\n'));
await change('www/index.html','<h1>かなたけ NFC検証</h1>','<h1>かなたけ NFC検証・内部TestFlight</h1>');
if (dedicated) {
  const overlay = new URL('./ios-nfc-staging/', import.meta.url);
  await write(app+'/KanatakeNfcPlugin.swift', await readFile(new URL('KanatakeNfcDiagnostic.swift',overlay),'utf8'));
  // Replace only the native JS entry point in the scratch copy; production and Web NFC are unchanged.
  await change('www/visit-nfc.js',[
    '  if(nativeAvailable){',
    '    try{await bridge().scan();}',
    '    catch{el("nfc-visit-message").textContent="NFCを読み取れませんでした。もう一度お試しください。";}',
    '    return;',
    '  }'
  ].join('\n'), (await readFile(new URL('nfc-diagnostic-handler.js',overlay),'utf8')).trimEnd());
  // The dedicated bridge returns one result per scan, not a separate listener event.
  const visitJs = await read('www/visit-nfc.js');
  const begin = '      if(nativeAvailable){\n        await bridge().addListener("tagRead",event=>{';
  const end = '\n      }\n    }\n  }catch{nativeAvailable=false;nativeBackground=false;}';
  const startAt = visitJs.indexOf(begin);
  const endAt = visitJs.indexOf(end, startAt + begin.length);
  if (startAt < 0 || endAt < 0 || visitJs.lastIndexOf(begin) !== startAt)
    throw Error('Review changed listener before TestFlight');
  await write('www/visit-nfc.js',visitJs.slice(0,startAt)+visitJs.slice(endAt+'\n      }'.length));
  await change('www/checkin-offline.js','    const raw = JSON.stringify(state);',[
    '    // Keep terminal diagnostics without keeping an already rejected tag credential.',
    '    state.records = state.records.map(function (item) {',
    '      if (item.status !== "rejected" || item.checkin_method !== "nfc") return item;',
    '      const {nfc_token, nfc_uid, nfc_counter, ...diagnostic} = item;',
    '      return diagnostic;',
    '    });',
    '    const raw = JSON.stringify(state);'
  ].join('\n'));
}
// Declare the app's own use of its local Preferences; add the resource only to this scratch project.
const privacyRef='E07E2EC60000000000000001';
const privacyBuild='E07E2EC60000000000000002';
await change(xcode,'/* Begin PBXBuildFile section */','/* Begin PBXBuildFile section */\n\t\t'+privacyBuild+
  ' /* PrivacyInfo.xcprivacy in Resources */ = {isa = PBXBuildFile; fileRef = '+privacyRef+' /* PrivacyInfo.xcprivacy */; };');
await change(xcode,'/* Begin PBXFileReference section */','/* Begin PBXFileReference section */\n\t\t'+privacyRef+
  ' /* PrivacyInfo.xcprivacy */ = {isa = PBXFileReference; lastKnownFileType = text.xml; path = PrivacyInfo.xcprivacy; sourceTree = "<group>"; };');
await change(xcode,'\t\t\t\t504EC3131FED79650016851F /* Info.plist */,','\t\t\t\t504EC3131FED79650016851F /* Info.plist */,\n\t\t\t\t'+privacyRef+' /* PrivacyInfo.xcprivacy */,');
await change(xcode,'\t\t\t\t504EC30F1FED79650016851F /* Assets.xcassets in Resources */,','\t\t\t\t504EC30F1FED79650016851F /* Assets.xcassets in Resources */,\n\t\t\t\t'+privacyBuild+' /* PrivacyInfo.xcprivacy in Resources */,');
await write(app+'/PrivacyInfo.xcprivacy','<?xml version="1.0" encoding="UTF-8"?>\n'+
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'+
  '<plist version="1.0"><dict><key>NSPrivacyTracking</key><false/>'+
  '<key>NSPrivacyAccessedAPITypes</key><array><dict><key>NSPrivacyAccessedAPIType</key>'+
  '<string>NSPrivacyAccessedAPICategoryUserDefaults</string>'+
  '<key>NSPrivacyAccessedAPITypeReasons</key><array><string>CA92.1</string></array></dict></array></dict></plist>\n');

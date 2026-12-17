// Generate the isolated NFC payload for one of two explicit, internal-only distribution targets.
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const links = process.argv.length === 4 && process.argv[3] === '--dedicated-links';
const dedicated = links || (process.argv.length === 4 && process.argv[3] === '--dedicated');
const approval = links ? 'NFC_STAGE_LINKS_APPROVED' : dedicated ? 'NFC_STAGE_TESTFLIGHT_APPROVED' : 'NFC_TESTFLIGHT_APPROVED';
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
if (links) {
  const overlay = new URL('./ios-nfc-staging/', import.meta.url);
  const appPath = '/kanatae-app/nfc/staging/';
  const sendReady = [
    '    override func load() {',
    '        NotificationCenter.default.addObserver(self, selector: #selector(backgroundReadAvailable(_:)),',
    '            name: KanatakeNfcLinkInbox.didReceive, object: nil)',
    '    }',
    '',
    '    deinit { NotificationCenter.default.removeObserver(self) }',
    '',
    '    @objc private func backgroundReadAvailable(_ notification: Notification) {',
    '        notifyListeners("backgroundReadReady", data: [:])',
    '    }',
    '',
    '    @objc func takeBackgroundRead(_ call: CAPPluginCall) {',
    '        DispatchQueue.main.async {',
    '            call.resolve(["events": KanatakeNfcLinkInbox.shared.peek()])',
    '        }',
    '    }',
    '',
    '    @objc func ackBackgroundRead(_ call: CAPPluginCall) {',
    '        DispatchQueue.main.async {',
    '            if let id = call.getString("id") { KanatakeNfcLinkInbox.shared.acknowledge(id) }',
    '            call.resolve()',
    '        }',
    '    }',
    ''
  ].join('\n');
  const native = app+'/KanatakeNfcPlugin.swift';
  await change(native,'CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise)',[
    'CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),',
    '        CAPPluginMethod(name: "takeBackgroundRead", returnType: CAPPluginReturnPromise),',
    '        CAPPluginMethod(name: "ackBackgroundRead", returnType: CAPPluginReturnPromise)'
  ].join('\n'));
  await change(native,'    @objc func capabilities(_ call: CAPPluginCall) {',sendReady+'\n    @objc func capabilities(_ call: CAPPluginCall) {');
  await change(native,'"background": false','"background": true');
  await change(native,'urlParts.host?.lowercased() == "kimura-jane.github.io",','');
  await change(native,'["/kanatae-app/nfc/", "/kanatae-app/nfc"].contains(urlParts.percentEncodedPath) else {',
    '((urlParts.host?.lowercased() == "kimura-jane.github.io" && ["/kanatae-app/nfc/", "/kanatae-app/nfc"].contains(urlParts.percentEncodedPath)) || '+
    '(urlParts.host?.lowercased() == "kanatake-nfc-links-staging.la-kofu.workers.dev" && urlParts.percentEncodedPath == "'+appPath+'")) else {');
  await change(native,'urlParts.percentEncodedPath = "/kanatae-app/nfc/"',
    'if urlParts.percentEncodedPath == "/kanatae-app/nfc" { urlParts.percentEncodedPath = "/kanatae-app/nfc/" }');
  await write(native,(await read(native))+'\n'+await readFile(new URL('KanatakeNfcLinkInbox.swift',overlay),'utf8'));
  await change(app+'/AppDelegate.swift',
    'return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)',
    'return KanatakeNfcLinkInbox.shared.accept(userActivity)');
  await change(app+'/SceneDelegate.swift',
    '        window = UIWindow(windowScene: windowScene)',
    '        for activity in connectionOptions.userActivities { KanatakeNfcLinkInbox.shared.accept(activity) }\n        window = UIWindow(windowScene: windowScene)');
  // The isolated app does not have other incoming URL features. Do not dispatch raw
  // launch/continue URLs to JS or let navigation itself trigger the NFC pipeline.
  await change(app+'/SceneDelegate.swift','        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)\n','');
  await change(app+'/SceneDelegate.swift','        SceneDelegateProxy.shared.scene(scene, continue: userActivity)',
    '        KanatakeNfcLinkInbox.shared.accept(userActivity)');
  await change(app+'/App.entitlements','</dict>',
    '\t<key>com.apple.developer.associated-domains</key>\n\t<array><string>applinks:kanatake-nfc-links-staging.la-kofu.workers.dev</string></array>\n</dict>');
  const visit = 'www/visit-nfc.js';
  await change(visit,'if(url.origin!==LINK_ORIGIN||url.pathname!==LINK_PATH||url.username||url.password||url.search)return null;',[
    'const isBackground=source==="ios_background";',
    '  const workerLink=url.origin==="https://kanatake-nfc-links-staging.la-kofu.workers.dev"&&url.pathname==="'+appPath+'";',
    '  const legacyReader=url.origin===LINK_ORIGIN&&url.pathname===LINK_PATH;',
    '  if(!(workerLink||(!isBackground&&legacyReader))||url.username||url.password||url.search)return null;'
  ].join('\n'));
  await change(visit,'try{await onRead(payload);}finally{busy=false;}','try{return await onRead(payload);}finally{busy=false;}');
  await change(visit,'async function scan(){',(await readFile(new URL('nfc-background-handler.js',overlay),'utf8'))+'async function scan(){');
  await change(visit,'button.disabled=false;','button.disabled=false;\n      void drainBackgroundReads();');
  await change(visit,'nativeAvailable=cap.available===true;nativeBackground=cap.background===true;',
    'nativeAvailable=cap.available===true;nativeBackground=cap.background===true;\n      if(nativeAvailable&&nativeBackground)await bridge().addListener("backgroundReadReady",()=>{void drainBackgroundReads();});');
  await change(visit,'render();autoScan();}', 'render();autoScan();void drainBackgroundReads();}');
  await change(visit,'function enter(){active=true;render();refresh();autoScan();}',
    'function enter(){active=true;el("nfc-visit-start").dataset.fallback="true";render();refresh();autoScan();void drainBackgroundReads();}');
  const stageScript='www/stage.js';
  await change(stageScript,'  async function sync(scan) {\n    try {','  async function sync(scan) {\n    let stored=false;\n    try {');
  await change(stageScript,"if (scan.nfc_source !== 'ios_reader') return;", "if (!['ios_reader','ios_background'].includes(scan.nfc_source)) return false;");
  await change(stageScript,'await queue.enqueue({...scan, device_id:id});','await queue.enqueue({...scan, device_id:id});\n        stored=true;');
  await change(stageScript,"      message('テスト受付を確認できません。未送信の件数を確認し、再接続してください');\n    }",
    "      message('テスト受付を確認できません。未送信の件数を確認し、再接続してください');\n    }\n    return stored;");
  await change('www/index.html','お店のポイントは増えません',
    'お店のポイントは増えません<br>対応iPhoneでは、タグをかざして表示されるNFC通知をタップ');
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
// The links-only inbox uses systemUptime solely to expire entries on-device.
const bootTimeReason = links ? '<dict><key>NSPrivacyAccessedAPIType</key>'+
  '<string>NSPrivacyAccessedAPICategorySystemBootTime</string><key>NSPrivacyAccessedAPITypeReasons</key>'+
  '<array><string>35F9.1</string></array></dict>' : '';
await write(app+'/PrivacyInfo.xcprivacy','<?xml version="1.0" encoding="UTF-8"?>\n'+
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'+
  '<plist version="1.0"><dict><key>NSPrivacyTracking</key><false/>'+
  '<key>NSPrivacyAccessedAPITypes</key><array><dict><key>NSPrivacyAccessedAPIType</key>'+
  '<string>NSPrivacyAccessedAPICategoryUserDefaults</string>'+
  '<key>NSPrivacyAccessedAPITypeReasons</key><array><string>CA92.1</string></array></dict>'+bootTimeReason+'</array></dict></plist>\n');

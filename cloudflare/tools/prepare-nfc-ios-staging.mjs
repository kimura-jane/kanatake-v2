// Generates an isolated, NFC-only iPhone test project. Does not install, sign or deploy.
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const [dest, api, bundle, ...more] = process.argv.slice(2);
const source = await realpath(fileURLToPath(new URL('../../', import.meta.url)));
const src = name => readFile(join(source, name), 'utf8');
const prod = 'https://kanatake-api.la-kofu.workers.dev';
// Confirm the account before changing this pin. No arbitrary *.workers.dev target.
if (!dest || more.length || api !== 'https://kanatake-nfc-staging.la-kofu.workers.dev'
    || !/^com\.kanatake\.app\.nfcstaging(?:\.[a-z0-9-]+)*$/.test(bundle ?? '')) {
  throw Error('Pass a new directory outside this checkout, the confirmed staging origin, and a separate com.kanatake.app.nfcstaging[.suffix] bundle ID.');
}
const out = join(await realpath(dirname(resolve(dest))), basename(resolve(dest)));
if (out === source || out.startsWith(source + sep)) throw Error('Choose a directory outside the checkout.');
function replace(s, old, value, count = 1) {
  if (s.split(old).length !== count + 1) throw Error('Source changed; review staging isolation before proceeding.');
  return s.replaceAll(old, value);
}
const files = new Map();
const put = (name, text) => files.set(name, text);
const info = 'ios/App/App/Info.plist';
const delegate = 'ios/App/App/AppDelegate.swift';
const ent = 'ios/App/App/App.entitlements';
const proj = 'ios/App/App.xcodeproj/project.pbxproj';
const spm = 'ios/App/CapApp-SPM/Package.swift';
put(proj, replace(await src(proj), 'PRODUCT_BUNDLE_IDENTIFIER = com.kanatake.app;', 'PRODUCT_BUNDLE_IDENTIFIER = ' + bundle + ';', 2));
put(info, replace(await src(info), '<string>kanatake</string>', '<string>かなたけ検証</string>'));
put(delegate, replace(await src(delegate), '        application.registerForRemoteNotifications()', '        // No APNs in the isolated test app.'));
put(ent, replace(await src(ent), '\t<key>aps-environment</key>\n\t<string>development</string>\n', ''));
put(spm, replace(await src(spm), '                .product(name: "CapacitorPushNotifications", package: "capacitor-plugins"),\n', ''));
const deps = JSON.parse(await src('package.json')).dependencies;
const dependencies = { '@capacitor/preferences': '8.0.0' };
for (const name of ['@capacitor/cli','@capacitor/core','@capacitor/ios']) {
  if (deps[name] !== '8.5.3') throw Error('Review the new Capacitor version before staging.');
  dependencies[name] = deps[name];
}
const config = { appId: bundle, appName: 'かなたけ検証', webDir: 'www', loggingBehavior: 'none',
  includePlugins: ['@capacitor/preferences'], cordova: { accessOrigins: [api] } };
put('package.json', JSON.stringify({ name: 'kanatake-nfc-stage', private: true, version: '0.0.1', dependencies }, null, 2));
put('capacitor.config.json', JSON.stringify(config, null, 2));
let queue = replace(await src('www/checkin-offline.js'), prod + '/checkin-v2', api + '/checkin-v2');
queue = replace(queue, 'kanatake_pending_checkins_v1', 'kanatake_stage_pending_v1');
let visit = replace(await src('www/visit-nfc.js'), prod, api);
visit = replace(visit, 'kanatake_visit_policy_v1', 'kanatake_stage_policy_v1', 2);
put('www/checkin-offline.js', queue);
put('www/visit-nfc.js', visit);
for (const file of ['index.html','stage.js']) {
  put('www/' + file, replace(await src('cloudflare/tools/ios-nfc-staging/' + file), '__STAGE_API__', api));
}
for (const [file, body] of files) {
  if (/kanatake-api\.|kanatae-push\.|registerForRemoteNotifications\(|PushNotifications|aps-environment|kanatake_pending_checkins_v1|kanatake_visit_policy_v1/.test(body))
    throw Error('Unexpected production setting in ' + file);
}
await mkdir(out);
for (const path of ['ios/debug.xcconfig','ios/App/CapApp-SPM/Sources','ios/App/App/Base.lproj',
    'ios/App/App/Assets.xcassets','ios/App/App/SceneDelegate.swift','ios/App/App/KanatakeNfcPlugin.swift']) {
  await cp(join(source, path), join(out, path), { recursive: true });
}
for (const [file, text] of files) {
  await mkdir(dirname(join(out, file)), {recursive:true});
  await writeFile(join(out, file), text, {flag:'wx'});
}
console.log('Isolated NFC project prepared. Install dependencies and run cap sync ios in the NEW directory only.');

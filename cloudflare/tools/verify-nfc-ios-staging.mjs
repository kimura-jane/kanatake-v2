// Node 24, Playwright + Chromium. No Cloudflare requests, real device IDs, or tag credentials.
// node cloudflare/tools/verify-nfc-ios-staging.mjs <isolated project directory after cap sync ios>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');
const api = 'https://kanatake-nfc-staging.la-kofu.workers.dev';
const www = 'https://kanatake-ui.invalid';
const dir = resolve(process.argv[2]);
const app = join(dir, 'ios/App/App');
const links = process.argv[3] === '--testflight-links';
const dedicated = links || process.argv[3] === '--testflight-dedicated';
const testflight = dedicated || process.argv[3] === '--testflight';
const read = path => readFileSync(path,'utf8');
const cap = JSON.parse(read(join(app,'capacitor.config.json')));
if (testflight) assert.equal(cap.appId,dedicated?'com.kanatake.app.nfcstaging':'com.kanatake.app');
else assert.match(cap.appId, /^com\.kanatake\.app\.nfcstaging(?:\.[a-z0-9-]+)*$/);
assert.deepEqual(cap.packageClassList,['PreferencesPlugin']);
assert.equal(cap.loggingBehavior,'none');
assert.deepEqual(cap.cordova.accessOrigins,[api]);
assert.deepEqual(cap.server,testflight?{iosScheme:'kanatake-nfc-internal',hostname:'localhost'}:undefined);
const pbx = read(join(dir,'ios/App/App.xcodeproj/project.pbxproj'));
assert.equal(pbx.split('PRODUCT_BUNDLE_IDENTIFIER = ' + cap.appId + ';').length,3);
assert.equal(pbx.match(/PRODUCT_BUNDLE_IDENTIFIER = /g)?.length,2);
assert.doesNotMatch(read(join(app,'AppDelegate.swift')), /registerForRemoteNotifications\(/);
assert.doesNotMatch(read(join(app,'App.entitlements')), /aps-environment/);
assert.match(read(join(app,'App.entitlements')), /<string>TAG<\/string>/);
assert.doesNotMatch(read(join(dir,'ios/App/CapApp-SPM/Package.swift')), /PushNotifications/);
const swift = read(join(app,'KanatakeNfcPlugin.swift'));
if(dedicated) {
  if (links) {
    assert.match(swift,/activity\.ndefMessagePayload\.records/);
    assert.match(swift,/record\.typeNameFormat == \.nfcWellKnown/);
    assert.match(swift,/record\.wellKnownTypeURIPayload\(\)/);
    assert.match(read(join(app,'AppDelegate.swift')),/KanatakeNfcLinkInbox\.shared\.accept\(userActivity\)/);
    assert.match(read(join(app,'SceneDelegate.swift')),/connectionOptions\.userActivities/);
    assert.match(read(join(app,'SceneDelegate.swift')),/KanatakeNfcLinkInbox\.shared\.accept\(userActivity\)/);
    assert.match(read(join(app,'App.entitlements')),/applinks:kanatake-nfc-links-staging\.la-kofu\.workers\.dev/);
  } else assert.equal(swift,read(fileURLToPath(new URL('./ios-nfc-staging/KanatakeNfcDiagnostic.swift',import.meta.url))));
  const visit = read(join(app,'public/visit-nfc.js'));
  assert.match(visit,/const event=await bridge\(\)\.scan\(\)/);
  assert.doesNotMatch(visit,/addListener\("tagRead"|takePending/);
} else {
  assert.match(swift,/notifyListeners\("tagRead"/);
}
const names = ['index.html','stage.js','visit-nfc.js','checkin-offline.js'];
for (const name of names) assert.equal(read(join(app,'public',name)),read(join(dir,'www',name)));
for (const file of readdirSync(join(app,'public'))) {
  const body = read(join(app,'public',file));
  if (!names.includes(file)) assert.equal(body,'');
  assert.doesNotMatch(body, /kanatake-api\.|kanatae-push\.|PushNotifications|kanatake_pending_checkins_v1|kanatake_visit_policy_v1/);
}
const scratch = mkdtempSync(join(tmpdir(),'kanatake-local-'));
const workerDir = join(scratch,'worker');
execFileSync(process.execPath,[fileURLToPath(new URL('prepare-nfc-staging.mjs', import.meta.url)),workerDir,randomUUID()]);
const {default:worker} = await import(pathToFileURL(join(workerDir,'entry.mjs')));
const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys=ON;');
for (const migration of readdirSync(join(workerDir,'migrations')).sort())
  db.exec(read(join(workerDir,'migrations',migration)));
rmSync(scratch,{recursive:true});
function statement(query, args = []) {
  const execute = () => {
    const s = db.prepare(query);
    if (/^\s*(SELECT|PRAGMA)\b|\bRETURNING\b/i.test(query)) return {results:s.all(...args)};
    return {results:[],meta:{changes:Number(s.run(...args).changes)}};
  };
  return {bind:(...v)=>statement(query,v),execute,first:async()=>execute().results[0]??null,all:async()=>execute(),run:async()=>execute()};
}
const env = {ADMIN_PASSWORD:randomUUID(),STAGE_DB:{
  prepare:statement,
  async batch(items) {
    db.exec('BEGIN');
    try { const data=items.map(s=>s.execute()); db.exec('COMMIT'); return data; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }
}};
const uid = '04abcdef123456';
const key = randomBytes(32).toString('hex');
db.prepare('INSERT INTO nfc_tags(uid,enabled) VALUES(?,1)').run(uid);
db.prepare('INSERT INTO nfc_tag_credentials(uid,token_hash) VALUES(?,?)').run(uid,createHash('sha256').update(key).digest('hex'));
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
try {
  const page = await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  const unknown = [], errors = [], sent = [];
  page.on('pageerror',e=>errors.push(e.name));
  await page.route('**/*',async route=>{
    const r=route.request(), url = new URL(r.url()), file=url.pathname.slice(1);
    if (url.origin === www && names.includes(file))
      return route.fulfill({contentType:file.endsWith('.js')?'application/javascript':'text/html; charset=utf-8',body:read(join(app,'public',file))});
    if (url.origin !== api || !['/devices','/points','/checkin-policy','/checkin-v2'].includes(url.pathname)) {
      unknown.push(url.origin); return route.abort();
    }
    if (r.method() === 'POST') sent.push(url.pathname);
    const response = await worker.fetch(new Request(r.url(),{method:r.method(),headers:r.headers(),body:r.postData()??undefined}),env);
    return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  await page.addInitScript(({uid,key,testflight,dedicated,links})=>{
    const defaultGroup='CapacitorStorage';
    let group=defaultGroup;
    const qualified = key => 'pref:'+group+':'+key;
    localStorage.setItem('pref:'+defaultGroup+':kanatake_device_id','production-preference');
    localStorage.setItem('pref:'+defaultGroup+':kanatake_stage_device_v1','invalid-invalid-legacy');
    window.testflightPrefAccess = [];
    let listener, signal;
    const inbox=[];
    const read = async () => {
      await new Promise(resolve=>setTimeout(resolve,30));
      const code=window.mockScanError;
      if(code) throw Object.assign(Error('Never display '+key),{code});
      const counter = Number(localStorage.getItem('mockCounter')) + 1;
      localStorage.setItem('mockCounter',String(counter));
      const event={uid,source:window.mockInvalidSource?'url_open':'ios_reader',
        url:'https://kimura-jane.github.io/kanatae-app/nfc/#k='+key+'&m='+uid+'x'+counter.toString(16).padStart(6,'0')};
      if(dedicated) return event;
      listener(event);
    };
    window.deliverBackgroundFixture=(path='/kanatae-app/nfc/staging/')=>{
      const n=Number(localStorage.getItem('mockCounter'))+1;
      localStorage.setItem('mockCounter',String(n));
      inbox.push({id:'fixture-'+n,source:'ios_background',url:'https://kanatake-nfc-links-staging.la-kofu.workers.dev'+path+'#k='+key+'&m='+uid+'x'+n.toString(16).padStart(6,'0')});
      signal?.();
    };
    window.mockBackgroundUnacked=()=>inbox.length;
    if(links&&localStorage.getItem('mockColdNfc')==='yes'){
      localStorage.removeItem('mockColdNfc');
      window.deliverBackgroundFixture();
    }
    // Simulate only the native bridge, never the business logic or the network.
    window.Capacitor={isNativePlatform:()=>true,isPluginAvailable:name=>name==='KanatakeNfc', Plugins:{
      KanatakeNfc:{capabilities:async()=>({available:true,background:links}),
        addListener:async (event,callback)=>{if(event==='tagRead') listener=callback; if(event==='backgroundReadReady')signal=callback;},
        takeBackgroundRead:async()=>({events:inbox.slice(0,1)}),
        ackBackgroundRead:async({id})=>{if(inbox[0]?.id===id)inbox.shift();},
        takePending:async()=>({events:[]}),scan:read},
      Preferences:{configure:async({group:name})=>{group=name;},
        get:async({key})=>{if(testflight)window.testflightPrefAccess.push(group);return {value: testflight?localStorage.getItem(qualified(key)):localStorage.getItem('pref:'+key)};},
        set:async({key,value})=>{if(testflight)window.testflightPrefAccess.push(group);localStorage.setItem(testflight?qualified(key):'pref:'+key,value);}}
    }};
    localStorage.setItem('kanatake_device_id','ignored-production-sentinel');
    localStorage.setItem('kanatake_pending_checkins_v1','untouched');
  },{uid,key,testflight,dedicated,links});
  const status = text => page.locator('#status').getByText(text,{exact:true}).waitFor();
  const scans = () => sent.filter(p=>p==='/checkin-v2').length;
  await page.goto(www+'/index.html');
  await status('検証環境に接続しました');
  assert.equal(await page.locator('#points').innerText(),'0');
  assert.equal(scans(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  // No real traffic: a disallowed origin must be rejected by the JS allowlist itself.
  assert.equal(await page.evaluate(async()=>{try{ await fetch('https://other.invalid/checkin-v2',{method:'POST'}); }catch(e){return e.message==='Staging only';}}),true);
  const readButton=page.locator('#nfc-visit-start');
  const nfcText=page.locator('#nfc-visit-message');
  if(dedicated) {
    for(const code of ['NFC02','NFC03','NFC04','NFC05','NFC06','NFC07','NFC08','NFC09','NFC10','NFC11','NFC14','unknown']) {
      await page.evaluate(value=>{window.mockScanError=value;},code);
      await readButton.click();
      await nfcText.getByText('（'+(code==='unknown'?'NFC12':code)+'）').waitFor();
      assert.equal(await readButton.isEnabled(),true);
      assert.equal(scans(),0);
    }
    await page.evaluate(()=>{window.mockScanError=null;window.mockInvalidSource=true;});
    await readButton.click();
    await nfcText.getByText('（NFC13）').waitFor();
    assert.equal(scans(),0);
    assert.match(await page.locator('#pending').innerText(),/未送信 0件/);
    assert.equal(await page.locator('#points').innerText(),'0');
    assert.equal((await page.locator('body').innerText()).includes(key),false);
    assert.equal((await page.locator('body').innerText()).includes(uid),false);
    await page.evaluate(()=>{window.mockInvalidSource=false;});
    // A good physical-read result and disabled staging tag are distinct outcomes.
    db.prepare('UPDATE nfc_tags SET enabled=0 WHERE uid=?').run(uid);
    await readButton.click();
    await nfcText.getByText('タグを読み取りました',{exact:true}).waitFor();
    await status('このタグはテスト受付の対象外です');
    assert.equal(scans(),1);
    assert.equal(await page.locator('#points').innerText(),'0');
    assert.match(await page.locator('#pending').innerText(),/対象外 1件/);
    const stored=await page.evaluate(()=>['kanatake_stage_pending_v1','pref:KanatakeNfcStagingTestFlightV1:kanatake_stage_pending_v1']
      .map(name=>JSON.parse(localStorage.getItem(name)).records));
    for(const records of stored) {
      assert.equal(records.length,1);
      assert.equal(records[0].status,'rejected');
      for(const field of ['nfc_token','nfc_uid','nfc_counter']) assert.equal(field in records[0],false);
    }
    db.prepare('UPDATE nfc_tags SET enabled=1 WHERE uid=?').run(uid);
    sent.length=0;
  }
  if(links) {
    // An otherwise identical URL/navigation without an NFC bridge result never submits.
    await page.evaluate(()=>{history.replaceState({},'','/index.html#mock-ordinary-link');window.dispatchEvent(new Event('popstate'));});
    assert.equal(scans(),0);
    await page.evaluate(()=>window.deliverBackgroundFixture('/kanatae-app/nfc/'));
    await page.waitForFunction(()=>window.mockBackgroundUnacked()===0);
    assert.equal(scans(),0);
  }
  await page.context().setOffline(true);
  if(links) await page.evaluate(()=>window.deliverBackgroundFixture());
  else await page.locator('#nfc-visit-start').click();
  await page.locator('#pending').getByText(/未送信 1件/).waitFor();
  if(links) {
    await nfcText.getByText('NFC通知からタグを読み取りました',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.mockBackgroundUnacked()),0);
  } else if(dedicated) await nfcText.getByText('タグを読み取りました',{exact:true}).waitFor();
  assert.equal(scans(),0);
  await page.reload();
  await page.locator('#pending').getByText(/未送信 1件/).waitFor();
  await page.context().setOffline(false);
  await status('テスト受付が完了しました');
  assert.equal(scans(),1);
  assert.equal(await page.locator('#points').innerText(),'1');
  await page.locator('#nfc-visit-start').click();
  await status('本日はすでに受付済みです');
  assert.equal(scans(),2);
  assert.equal(await page.locator('#points').innerText(),'1');
  if(links) {
    // A new WebView instance receives a cold/native pending event with no in-app scan.
    await page.evaluate(()=>localStorage.setItem('mockColdNfc','yes'));
    await page.reload();
    await nfcText.getByText('NFC通知からタグを読み取りました',{exact:true}).waitFor();
    assert.equal(scans(),3);
    assert.equal(await page.locator('#points').innerText(),'1');
    assert.equal(await page.evaluate(()=>window.mockBackgroundUnacked()),0);
    assert.equal(await readButton.isVisible(),true);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkin_logs').get().n,1);
  assert.match(db.prepare('SELECT device_id FROM devices').get().device_id,/^stage-/);
  assert.equal(await page.evaluate(()=>localStorage.getItem('kanatake_pending_checkins_v1')),'untouched');
  assert.equal(await page.evaluate(()=>localStorage.getItem('kanatake_stage_pending_v1').includes('nfc_token')),false);
  assert.equal((await page.locator('body').innerText()).includes(key),false);
  if(testflight) {
    const groups=await page.evaluate(()=>window.testflightPrefAccess);
    assert.ok(groups.length>0);
    assert.deepEqual([...new Set(groups)],[dedicated?'KanatakeNfcStagingTestFlightV1':'KanatakeNfcInternalTestFlightV1']);
    assert.equal(await page.evaluate(()=>localStorage.getItem('pref:CapacitorStorage:kanatake_device_id')),'production-preference');
    assert.equal(await page.evaluate(()=>localStorage.getItem('pref:CapacitorStorage:kanatake_stage_device_v1')),'invalid-invalid-legacy');
  }
  assert.deepEqual(unknown,[]);
  assert.deepEqual(errors,[]);
  console.log('PASS: generated iOS web assets, stage-only routes, offline/reload/retry, one point, daily duplicate rejected, zero external requests.');
} finally { await browser.close(); db.close(); }

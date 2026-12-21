// Node 24 + Playwright / Chromium. Real app HTML & JS, isolated Worker and in-memory D1.
// No prod traffic: every browser request is intercepted and Worker fetch is local.
'use strict';
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { readFileSync, existsSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');

const root = resolve(__dirname, '../..');
const www = process.argv[2] ? resolve(process.argv[2]) : join(root, 'www');
const read = p => readFileSync(p, 'utf8');
const origin = 'https://ui.invalid';
const api = 'https://kanatake-api.la-kofu.workers.dev';
const day = '2026-12-27';
const then = '2026-12-27T02:00:00.000Z';
const uid = '04acbd12345678';
const token = randomBytes(32).toString('hex');
const qKey = 'kanatake_pending_checkins_v1';
const deviceKey = 'kanatake_device_id';
const prodPath = '/kanatae-app/nfc/';
const deviceId = 'dev_fixture_legacy';
const qrID = 'legacy-qr-before-upgrade';
const db = new DatabaseSync(':memory:');
db.exec(`
 PRAGMA foreign_keys=ON;
 CREATE TABLE devices(device_id TEXT PRIMARY KEY);
 CREATE TABLE stamp_points(device_id TEXT PRIMARY KEY,current_points INTEGER DEFAULT 0,total_redeemed INTEGER DEFAULT 0,megami_coupon_active INTEGER DEFAULT 0);
 CREATE TABLE checkin_claims_v2(request_id TEXT PRIMARY KEY,device_id TEXT NOT NULL,checkin_date_jst TEXT NOT NULL,attempt_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT(datetime('now')), UNIQUE(device_id,checkin_date_jst));
 CREATE TABLE checkin_logs(id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT,location_id INTEGER,checked_in_at TEXT,spot_name TEXT);
`);
for (const name of ['migration-nfc-review.sql','migration-nfc-credentials.sql']) db.exec(read(join(root, 'cloudflare', name)));
db.prepare('INSERT INTO devices(device_id) VALUES (?)').run(deviceId);
db.prepare('INSERT INTO stamp_points(device_id,current_points,total_redeemed) VALUES (?,17,3)').run(deviceId);
db.prepare('INSERT INTO nfc_tags(uid,enabled) VALUES(?,1)').run(uid);
db.prepare('INSERT INTO nfc_tag_credentials(uid,token_hash) VALUES (?,?)').run(uid, createHash('sha256').update(token).digest('hex'));
const balance = () => db.prepare('SELECT current_points FROM stamp_points WHERE device_id=?').get(deviceId).current_points;
function statement(query, args = []) {
  const execute = () => {
    const s = db.prepare(query);
    if (/^\s*(SELECT|PRAGMA)\b|\bRETURNING\b/i.test(query)) return {results:s.all(...args)};
    return {results:[],meta:{changes:Number(s.run(...args).changes)}};
  };
  return {execute,bind:(...v)=>statement(query,v),first:async()=>execute().results[0]??null,all:async()=>execute(),run:async()=>execute()};
}
const env = {NFC_CHECKIN_ENABLED:'1', NFC_CHECKIN_START_JST:'2026-12-27T11:00:00+09:00', DB:{prepare:statement, async batch(items){
  db.exec('BEGIN');
  try { const result=items.map(s=>s.execute()); db.exec('COMMIT'); return result; }
  catch(e) { db.exec('ROLLBACK'); throw e; }
}}};
const seed = ({deviceId,deviceKey,qrID,uid,token,qKey,prodPath,day,then}) => {
  const stored = key => localStorage.getItem('pref:'+key);
  if (!stored(deviceKey)) {
    localStorage.setItem('pref:'+deviceKey,deviceId);
    localStorage.setItem(deviceKey,'stale-local-id');
    localStorage.setItem('pref:'+qKey,JSON.stringify({revision:2,records:[{
      id:qrID,device_id:deviceId,qr_data:'fixture QR',status:'pending',spot_name:'',
      scanned_at:'2026-12-26T03:00:00.000Z',scanned_date_jst:'2026-12-26',latitude:35,longitude:139,accuracy:18
    }]}));
    localStorage.setItem(qKey,JSON.stringify({revision:1,records:[]}));
    localStorage.setItem('kanatake_visit_policy_v1',JSON.stringify({device:deviceId,policy:{
      qr_allowed:true,qr_exception:false,nfc_enabled:true,server_time:then
    }}));
    localStorage.setItem('cold','1');
    localStorage.setItem('offline','1');
  }
  Object.defineProperty(navigator,'onLine',{get(){return !localStorage.getItem('offline');}});
  let signal, counter=0;
  const inbox=[];
  const messages=[];
  window.testNFC = {
    queued:()=>JSON.parse(stored(qKey)).records,
    send:(path=prodPath,source='ios_background')=>{
      const c=(1+Number(localStorage.getItem('counter'))).toString();
      localStorage.setItem('counter',c);
      const payload={id:crypto.randomUUID(),url:'https://kimura-jane.github.io'+path+'#k='+token+'&m='+uid+'x'+c.padStart(6,'0'),source,receivedAt:then};
      inbox.push(payload);
      if(signal) signal();
    },
    ready:()=>!!signal, left:()=>inbox.length,
    warnings:messages,
    push:[], gps:0,
    moveOnline:()=>{ localStorage.removeItem('offline'); window.dispatchEvent(new Event('online')); },
    visible:()=>document.dispatchEvent(new Event('visibilitychange')),
    failStorage:false
  };
  const original=Storage.prototype.setItem;
  Storage.prototype.setItem=function(key,value){
    if(window.testNFC.failStorage && (key===qKey||key==='pref:'+qKey)) throw Error('fixture no storage');
    return original.call(this,key,value);
  };
  navigator.geolocation.getCurrentPosition=()=>{window.testNFC.gps++;};
  window.Html5Qrcode=class {
    async start(a,b,success){window.testNFC.scanQr=success;}
    async stop(){window.testNFC.stopped=true;} async clear(){}
  };
  if (localStorage.getItem('cold')) { localStorage.removeItem('cold'); window.testNFC.send(); }
  window.Capacitor={isNativePlatform:()=>true,isPluginAvailable:n=>n==='KanatakeNfc',Plugins:{
    KanatakeNfc:{
      capabilities:async()=>({available:true,background:true}),
      addListener:async (event,cb)=>{if(event==='backgroundReadReady')signal=cb;},
      takeBackgroundRead:async()=>({events:inbox.slice(0,1)}),
      ackBackgroundRead:async({id})=>{
        if(inbox[0]?.id!==id)throw Error('unexpected ack');
        if(inbox[0].source==='ios_background'&&inbox[0].url.includes(prodPath+'#')&&!window.testNFC.queued().some(r=>r.id===id))
          messages.push('ack before persistence');
        inbox.shift();
      },
      scan:async()=>({source:'ios_reader',uid,url:'https://kimura-jane.github.io'+prodPath+'#k='+token+'&m='+uid+'x'+String(500+(++counter)).padStart(6,'0')})
    },
    Preferences:{get:async({key})=>({value:stored(key)}),set:async({key,value})=>{localStorage.setItem('pref:'+key,value);}},
    PushNotifications:{addListener:async(name)=>{window.testNFC.push.push(name);},requestPermissions:async()=>({receive:'denied'})}
  }};
};
async function run(){
  const {default:worker} = await import('../worker-nfc-review.mjs');
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
  const oldFetch=globalThis.fetch, oldNow=Date.now;
  const checkins=[], errors=[];
  let offline=true, requestTime=then;
  try {
    const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Asia/Tokyo',serviceWorkers:'block'});
    const page=await context.newPage();
    page.setDefaultTimeout(5500);
    page.on('pageerror',e=>errors.push(e.name+':'+e.message.slice(0,70)));
    page.on('console',m=>{if(m.text().includes(token))errors.push('fixture token appeared in console');});
    const feed=[{date:day,name:'Fixture',time:'11:00-15:00',lat:35,lng:139},{date:'2026-12-26',name:'Fixture'}];
    globalThis.fetch=async input=>{
      assert.equal(String(input),'https://kimura-jane.github.io/kanatae-app/spots-feed.json');
      return Response.json(feed);
    };
    await context.route('**/*',async route=>{
      const req=route.request(), url=new URL(req.url());
      if (req.postData()?.includes(token) && (url.origin!==api||url.pathname!=='/checkin-v2')) errors.push('token in unrelated request');
      if (offline && url.origin!==origin) {
        if(url.pathname==='/checkin-v2')errors.push('offline API write attempted');
        return route.abort('internetdisconnected');
      }
      if(req.url().includes(token))errors.push('token in request URL');
      if(url.origin===origin&&/^\/[a-z0-9.-]+\.(html|js|css)$/.test(url.pathname)){
        const path=join(www,url.pathname.slice(1));
        if(existsSync(path))return route.fulfill({path});
      }
      if(['stylesheet','script'].includes(req.resourceType()))return route.fulfill({body:'',contentType:req.resourceType()==='script'?'application/javascript':'text/css'});
      if(req.resourceType()==='image'||req.resourceType()==='font')return route.fulfill({status:204});
      if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type'}});
      if(url.origin===api&&['/checkin-policy','/checkin-v2','/devices','/points','/checkin-history'].includes(url.pathname)){
        const body=req.postDataJSON();
        if (body.device_id!==deviceId) errors.push('wrong device ID');
        if (url.pathname==='/checkin-v2') checkins.push(body);
        const result=await worker.fetch(new Request(req.url(),{method:req.method(),headers:req.headers(),body:req.postData()||undefined}),env);
        return route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:await result.text()});
      }
      return route.fulfill({headers:{'Access-Control-Allow-Origin':'*'},json:url.pathname.endsWith('spots-feed.json')?feed:{ok:true,notices:[],coupons:[],reviews:[],active:false}});
    });
    // Keep Playwright's own timers live; only the browser and the Worker request clock use the test date.
    const originalWorker=worker.fetch.bind(worker);
    worker.fetch=async(...args)=>{
      Date.now=()=>Date.parse(requestTime);
      try{return originalWorker(...args);}finally{Date.now=oldNow;}
    };
    await page.clock.setFixedTime(new Date(then));
    await page.addInitScript(seed,{deviceId,deviceKey,qrID,uid,token,qKey,prodPath,day,then});
    const host=origin+'/index.html';
    const wait=async fn=>page.waitForFunction(fn).catch(async e=>{
      console.error('Fixture state:',await page.evaluate(()=>({
        left:window.testNFC.left(),queue:window.testNFC.queued().map(r=>r.status),
        result:document.getElementById('qr-result').textContent,
        warnings:window.testNFC.warnings, policy:window.KanatakeVisit.qrAllowed()
      })));
      throw e;
    });
    await page.goto(host);
    await wait(()=>window.testNFC.left()===0 && window.testNFC.queued().length===2);
    const queued=await page.evaluate(()=>window.testNFC.queued());
    assert.equal(queued[0].id,qrID);assert.equal(queued[1].nfc_source,'ios_background');
    assert.equal(await page.locator('#page-qr').isVisible(),true);
    assert.equal(await page.locator('#qr-visit-panel').isVisible(),true);
    assert.equal(await page.locator('#nfc-visit-start').isVisible(),true);
    assert.equal(await page.evaluate(()=>localStorage.getItem('kanatake_device_id')),deviceId);
    assert.equal(await page.evaluate(()=>window.testNFC.push.length),4);
    assert.deepEqual(await page.evaluate(()=>window.testNFC.warnings),[]);
    assert.equal(checkins.length,0);assert.equal(balance(),17);
    console.log('OK: existing native ID, QR receipt and Push listeners; cold NFC from home, offline, durable ack before sync');
    await page.reload();
    await wait(()=>window.testNFC.ready()&&window.testNFC.queued().length===2);
    assert.equal(await page.locator('#page-home').isVisible(),true);
    offline=false;
    await page.evaluate(()=>window.testNFC.moveOnline());
    await wait(()=>window.testNFC.queued().length===0&&document.querySelector('#stamp-current').textContent==='19');
    assert.equal(balance(),19);
    assert.deepEqual(checkins.map(b=>b.request_id),[qrID,queued[1].id]);
    assert.equal(checkins[0].qr_data,'fixture QR');
    assert.equal(checkins[0].latitude,null);
    assert.equal(checkins[1].nfc_token,token);
    console.log('OK: restart/reconnect; legacy QR + today NFC applied once via Worker/D1, original request IDs and points preserved');
    await page.goto(host+'#k='+token+'&m='+uid+'x000333');
    await page.evaluate(()=>window.testNFC.send('/kanatae-app/nfc/staging/'));
    await page.evaluate(()=>window.testNFC.send('/kanatae-app/nfc/','url_open'));
    await wait(()=>window.testNFC.left()===0);
    assert.equal(await page.locator('#page-home').isVisible(),true);
    assert.equal(checkins.length,2);
    await page.evaluate(()=>window.testNFC.send());
    await wait(()=>window.testNFC.left()===0&&document.querySelector('#qr-result').textContent.includes('すでに'));
    assert.equal(balance(),19);assert.equal(checkins.length,3);
    assert.deepEqual(await page.evaluate(()=>window.testNFC.warnings),[]);
    console.log('OK: ordinary URL, wrong source, staging path ignored; real bridge event from home -> visit; same-day duplicate denied');
    await page.click('#nfc-visit-start');
    await wait(()=>window.testNFC.queued().length===0&&!document.querySelector('#nfc-visit-start').disabled);
    assert.equal(checkins.at(-1).nfc_source,'ios_reader');
    await page.click('#qr-start-btn');
    await page.evaluate(()=>window.testNFC.scanQr('old QR'));
    assert.equal(checkins.at(-1).checkin_method,'qr');
    assert.equal(balance(),19);
    db.exec('UPDATE nfc_tags SET enabled=0');
    await page.evaluate(()=>window.testNFC.send());
    await wait(()=>window.testNFC.queued().some(r=>r.status==='rejected'));
    assert(!JSON.stringify(await page.evaluate(()=>window.testNFC.queued())).includes(token));
    assert.equal(balance(),19);
    console.log('OK: manual fallback, QR fallback, stopped tag rejection, no retained rejected tag key');
    db.exec('UPDATE nfc_tags SET enabled=1');
    await page.evaluate(()=>{window.testNFC.failStorage=true;window.testNFC.send();});
    await wait(()=>document.querySelector('#qr-result').textContent.includes('保存領域'));
    assert.equal(await page.evaluate(()=>window.testNFC.left()),1);
    await page.evaluate(()=>{window.testNFC.failStorage=false;window.testNFC.visible();});
    await wait(()=>window.testNFC.left()===0&&document.querySelector('#qr-result').textContent.includes('すでに'));
    assert.equal(balance(),19);
    assert.equal(await page.evaluate(()=>window.testNFC.gps),0);
    assert.deepEqual(await page.evaluate(()=>window.testNFC.warnings),[]);
    assert.equal(await page.locator('body').innerText().then(t=>t.includes(token)),false);
    assert.deepEqual(errors,[]);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    console.log('OK: storage failure holds native receipt; foreground retry, no GPS, no token UI/logs, no script errors, no horizontal overflow');
    const setDate=async d=>{
      requestTime=d;
      await page.clock.setFixedTime(new Date(d));
      await page.evaluate(()=>window.KanatakeVisit.refresh());
    };
    const qrVisible=()=>page.locator('#qr-visit-panel').isVisible();
    await setDate('2027-01-31T14:59:59.999Z');
    assert.equal(await qrVisible(),true);
    await page.evaluate(()=>{window.testNFC.stopped=false;});
    await page.click('#qr-start-btn');
    const prev=checkins.length;
    await setDate('2027-01-31T15:00:00.000Z');
    assert.equal(await qrVisible(),false);
    assert.equal(await page.evaluate(()=>window.testNFC.stopped),true);
    await page.evaluate(()=>window.testNFC.scanQr('should not be submitted'));
    assert.equal(checkins.length,prev);
    db.prepare('INSERT INTO qr_allowed_devices(device_id,enabled) VALUES(?,1)').run(deviceId);
    await page.evaluate(()=>window.KanatakeVisit.refresh());
    assert.equal(await qrVisible(),true);
    db.exec('UPDATE qr_allowed_devices SET enabled=0');
    await page.evaluate(()=>window.KanatakeVisit.refresh());
    assert.equal(await qrVisible(),false);
    assert.equal(await page.locator('#nfc-visit-start').isVisible(),true);
    console.log('OK: Jan 31 JST end, Feb 1 cutoff, QR scanner stopped, exception enabled and revoked; NFC stays visible');
    env.NFC_CHECKIN_ENABLED='0';
    await page.evaluate(()=>window.KanatakeVisit.refresh());
    assert.equal(await page.locator('#nfc-visit-start').isVisible(),false);
    await page.evaluate(async()=>{window.testNFC.send();await window.KanatakeVisit.refresh();});
    assert.equal(checkins.length,prev);
    assert.equal(balance(),19);
    assert.deepEqual(errors,[]);
    await wait(()=>document.querySelector('#qr-result').textContent.includes('停止中'));
    console.log('OK: disabled NFC policy never makes a points request');
    // No stale permission: only a positive policy may turn an iOS event into a submission.
    offline=true;
    await page.clock.setFixedTime(new Date(then));
    await page.evaluate(()=>{
      localStorage.removeItem('kanatake_visit_policy_v1');
      localStorage.setItem('cold','1');
      localStorage.setItem('offline','1');
    });
    await page.goto(host+'?first=1');
    await wait(()=>document.querySelector('#qr-result').textContent.includes('通信が必要'));
    assert.equal(await qrVisible(),true);
    assert.equal(await page.evaluate(()=>window.testNFC.left()),1);
    assert.equal(checkins.length,prev);
    assert.deepEqual(errors,[]);
    console.log('OK: first offline launch without cached policy explains QR fallback, no unsupported NFC submission');
  } catch(e) {
    console.error('Browser errors:',errors);
    throw e;
  } finally {
    Date.now=oldNow;globalThis.fetch=oldFetch;db.close();await browser.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});

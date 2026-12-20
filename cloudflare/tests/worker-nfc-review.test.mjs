import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../worker-nfc-review.mjs';

const ddl=readFileSync(new URL('../migration-nfc-review.sql',import.meta.url),'utf8');
function fixture(){
 const sql=new DatabaseSync(':memory:');
 sql.exec("PRAGMA foreign_keys=ON; CREATE TABLE devices(device_id TEXT PRIMARY KEY,created_at TEXT DEFAULT(datetime('now')),welcome_coupon_used INTEGER DEFAULT 0,birth_month INTEGER,birthday_coupon_used_year INTEGER); CREATE TABLE stamp_points(device_id TEXT PRIMARY KEY,current_points INTEGER DEFAULT 0,total_redeemed INTEGER DEFAULT 0,megami_coupon_active INTEGER DEFAULT 0); CREATE TABLE checkin_claims_v2(request_id TEXT PRIMARY KEY,device_id TEXT NOT NULL,checkin_date_jst TEXT NOT NULL,attempt_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT(datetime('now')),UNIQUE(device_id,checkin_date_jst)); CREATE TABLE checkin_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,device_id TEXT NOT NULL,location_id INTEGER NOT NULL,checked_in_at TEXT DEFAULT(datetime('now')),spot_name TEXT DEFAULT ''); CREATE TABLE coupon_operations_v1(id INTEGER PRIMARY KEY AUTOINCREMENT,device_id TEXT NOT NULL,operation TEXT NOT NULL,request_id TEXT NOT NULL,coupon_generation INTEGER NOT NULL,attempt_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT(datetime('now')),UNIQUE(device_id,operation,request_id)); CREATE TABLE reviews(id INTEGER PRIMARY KEY AUTOINCREMENT,device_id TEXT NOT NULL,nickname TEXT NOT NULL,body TEXT NOT NULL,approved INTEGER DEFAULT 0,owner_reply TEXT,owner_reply_at TEXT,created_at TEXT DEFAULT(datetime('now')));");
 sql.exec(ddl);
 sql.exec(readFileSync(new URL('../migration-nfc-credentials.sql',import.meta.url),'utf8'));
 const DB={
  prepare(query){return statement(query,[]);},
  async batch(items){
   sql.exec('BEGIN');
   try{const out=items.map(x=>x.execute());sql.exec('COMMIT');return out;}
   catch(e){sql.exec('ROLLBACK');throw e;}
  }
 };
 function statement(query,args){
   function execute(){
    const st=sql.prepare(query);
    if(/^\s*(SELECT|PRAGMA)\b/i.test(query)||/\bRETURNING\b/i.test(query)) return {results:st.all(...args)};
    const r=st.run(...args);return {results:[],meta:{changes:Number(r.changes)}};
   }
   return {bind(...a){return statement(query,a);},execute,async first(){return execute().results[0]??null;},async all(){return execute();},async run(){return execute();}};
 }
 const env={DB,ADMIN_PASSWORD:'test-password-only',NFC_CHECKIN_START_JST:'2026-12-27T11:00:00+09:00'};
 function day(iso){return new Date(Date.parse(iso)+32400000).toISOString().slice(0,10);}
 function payload(id,request,at,extra={}){return {device_id:id,request_id:request,qr_data:'store-fixture',scanned_at:at,scanned_date_jst:day(at),...extra};}
 async function call(path,body,now='2027-01-31T03:00:00Z',options={}){
  const originalNow=Date.now,originalFetch=globalThis.fetch;
  Date.now=()=>Date.parse(now);
  globalThis.fetch=async url=>{
   assert.equal(url,'https://kimura-jane.github.io/kanatae-app/spots-feed.json');
   if(options.feedError)throw Error('offline');
   return Response.json((options.days??['2027-01-28','2027-01-29','2027-01-30','2027-01-31','2027-02-01','2027-02-02','2027-03-01','2027-03-02']).map(date=>({date})));
  };
  try{
   const method=body===undefined?'GET':'POST';
   const res=await worker.fetch(new Request('https://example.test'+path,{method,headers:{'Content-Type':'application/json',...(options.admin?{Authorization:'Bearer test-password-only'}:{})},...(method==='POST'?{body:JSON.stringify(body)}:{})}),env);
   return {status:res.status,body:await res.json()};
  }finally{Date.now=originalNow;globalThis.fetch=originalFetch;}
 }
 function points(id){return sql.prepare('SELECT current_points FROM stamp_points WHERE device_id=?').get(id)?.current_points??0;}
 return {sql,env,call,payload,points};
}
const t0='2027-01-31T03:00:00Z', cutoff='2027-02-28T15:00:00Z';
test('exact QR, existing request replay and cross-request daily duplicate',async()=>{
 const f=fixture(),p=f.payload('d','r',t0);
 assert.equal((await f.call('/checkin-v2',p)).status,200);
 assert.equal((await f.call('/checkin-v2',p)).status,200);
 assert.equal((await f.call('/checkin-v2',{...p,request_id:'r2'})).status,409);
 assert.equal(f.points('d'),1);
 assert.equal(f.sql.prepare('SELECT count(*) AS n FROM checkin_logs').get().n,1);
 assert.equal(f.sql.prepare("SELECT count(*) AS n FROM checkin_audit_logs WHERE result='accepted'").get().n,1);
});
test('arbitrary nonempty QR remains accepted; empty QR and legacy route do not grant',async()=>{
 const f=fixture(),p=f.payload('d','r',t0);
 assert.equal((await f.call('/checkin-v2',{...p,qr_data:' '})).status,400);
 assert.equal((await f.call('/checkin-v2',{...p,qr_data:'any QR text'})).status,200);
 assert.equal((await f.call('/checkin',{device_id:'d',latitude:0,longitude:0,spot_lat:0,spot_lng:0})).status,426);
 assert.equal(f.points('d'),1);
});
test('server cutoff at JST midnight; permit and revoke with existing device, no extra registration',async()=>{
 const f=fixture();f.sql.prepare('INSERT INTO devices(device_id) VALUES(?)').run('d');
 assert.equal((await f.call('/checkin-policy',{device_id:'d'},'2027-02-28T14:59:59Z')).body.qr_allowed,true);
 assert.equal((await f.call('/checkin-policy',{device_id:'d'},cutoff)).body.qr_allowed,false);
 assert.equal((await f.call('/checkin-v2',f.payload('d','r',cutoff),cutoff)).status,403);
 assert.equal((await f.call('/admin/qr-allowed-devices',{device_id:'d',enabled:1},cutoff)).status,401);
 assert.equal((await f.call('/admin/qr-allowed-devices',{device_id:'missing',enabled:1},cutoff,{admin:true})).status,404);
 assert.equal((await f.call('/admin/qr-allowed-devices',{device_id:'d',enabled:1,note:'fixture'},cutoff,{admin:true})).status,200);
 assert.equal((await f.call('/checkin-v2',f.payload('d','r',cutoff),cutoff)).status,200);
 const list=await f.call('/admin/qr-allowed-devices',undefined,cutoff,{admin:true});
 assert.equal(list.body.devices[0].note,'fixture');assert.ok(list.body.devices[0].last_checkin_at);
 assert.equal(f.sql.prepare("SELECT reason FROM checkin_audit_logs WHERE request_id='r' AND result='accepted'").get().reason,'qr_exception');
 assert.equal((await f.call('/admin/qr-allowed-devices',{device_id:'d',enabled:0},cutoff,{admin:true})).status,200);
 assert.equal((await f.call('/checkin-policy',{device_id:'d'},cutoff)).body.qr_allowed,false);
 assert.equal((await f.call('/checkin-v2',f.payload('d','r2','2027-03-01T15:00:00Z'),'2027-03-01T15:00:00Z')).status,403);
 assert.equal(f.points('d'),1);
});
test('old and new review protocol, admin approval uses common grant, idempotent replay',async()=>{
 const f=fixture(),p=f.payload('d','old','2027-01-28T03:00:00Z');
 const old=await f.call('/checkin-v2',p);
 assert.equal(old.status,403);assert.equal(old.body.code,'checkin_pending_review');assert.equal(f.points('d'),0);
 assert.equal((await f.call('/checkin-v2',{...p,review_protocol:2})).status,202);
 assert.equal((await f.call('/checkin-v2',{...p,request_id:'different'})).status,409);
 assert.equal((await f.call('/admin/checkin-pending-reviews/resolve',{request_id:'old',action:'approve'},t0,{admin:true})).status,200);
 assert.equal(f.points('d'),1);
 assert.equal(f.sql.prepare('SELECT status FROM checkin_pending_reviews WHERE request_id=?').get('old').status,'approved');
 assert.equal((await f.call('/checkin-v2',p)).status,200);
 assert.equal((await f.call('/admin/checkin-pending-reviews/resolve',{request_id:'old',action:'approve'},t0,{admin:true})).status,409);
 assert.equal(f.points('d'),1);
});
test('pre-cutoff pending, schedule mismatch and feed outage do not auto-grant',async()=>{
 const f=fixture();
 const late=await f.call('/checkin-v2',f.payload('a','a1',t0),cutoff);
 assert.equal(late.body.code,'checkin_pending_review');
 for(const [id,opt] of [['b',{days:['2027-01-30']}],['c',{feedError:true}]]){
  const r=await f.call('/checkin-v2',f.payload(id,id+'1',t0),t0,opt);
  assert.equal(r.body.code,'checkin_pending_review');assert.equal(f.points(id),0);
 }
 assert.equal(f.points('a'),0);
});
test('retroactive cap: second past-date claim within 48h goes to review',async()=>{
 const f=fixture();
 f.sql.prepare('INSERT INTO checkin_claims_v2(request_id,device_id,checkin_date_jst,attempt_id,created_at) VALUES(?,?,?,?,?)').run('older','d','2027-01-29','a','2027-01-31 01:00:00');
 const r=await f.call('/checkin-v2',f.payload('d','retro','2027-01-30T03:00:00Z'));
 assert.equal(r.body.code,'checkin_pending_review');assert.equal(f.points('d'),0);
});
test('expired, future and NFC unsupported do not grant',async()=>{
 const f=fixture();
 assert.equal((await f.call('/checkin-v2',f.payload('d','a','2026-09-01T03:00:00Z'))).body.code,'checkin_expired');
 assert.equal((await f.call('/checkin-v2',f.payload('d','b','2027-02-01T03:00:00Z'))).body.code,'checkin_future');
 assert.equal((await f.call('/checkin-v2',f.payload('d','c',t0,{checkin_method:'nfc'}))).body.code,'nfc_not_enabled');
 assert.equal(f.points('d'),0);
});
test('JST birthday and existing 20-point coupon operation',async()=>{
 const f=fixture();
 f.sql.prepare('INSERT INTO devices(device_id,birth_month) VALUES(?,?)').run('d',3);
 f.sql.prepare('INSERT INTO stamp_points(device_id,current_points) VALUES(?,?)').run('d',21);
 const b=await f.call('/birthday-coupon/status',{device_id:'d'},cutoff);
 assert.equal(b.body.is_birth_month,true);
 const r=await f.call('/redeem-points',{device_id:'d',required_points:20,request_id:'coupon1',coupon_generation:0},cutoff);
 assert.equal(r.status,200);assert.equal(f.points('d'),1);
});

test('NFC admin provisioning, token hash, gate, UID/counter validation and replay',async()=>{
 const f=fixture(),uid='04aabbccddeeff';
 const create={uid,action:'register',label:'fixture tag'};
 assert.equal((await f.call('/admin/nfc-tags',create)).status,401);
 assert.equal((await f.call('/admin/nfc-tags',undefined)).status,401);
 const provision=await f.call('/admin/nfc-tags',create,t0,{admin:true});
 assert.equal(provision.status,200);
 const token=provision.body.token;
 assert.match(token,/^[0-9a-f]{64}$/);
 assert.notEqual(f.sql.prepare('SELECT token_hash FROM nfc_tag_credentials WHERE uid=?').get(uid).token_hash,token);
 const p=f.payload('a','nfc1',t0,{qr_data:undefined,checkin_method:'nfc',nfc_uid:uid,nfc_counter:'000001',nfc_token:token,nfc_source:'ios_background'});
 assert.equal((await f.call('/checkin-v2',p)).body.code,'nfc_not_enabled');
 f.env.NFC_CHECKIN_ENABLED='1';
 assert.equal((await f.call('/checkin-v2',p)).body.code,'nfc_tag_not_allowed');
 assert.equal((await f.call('/admin/nfc-tags',{uid,action:'update',enabled:1},t0,{admin:true})).status,200);
 assert.equal((await f.call('/checkin-v2',{...p,nfc_source:'url'})).body.code,'invalid_nfc_read');
 assert.equal((await f.call('/checkin-v2',{...p,nfc_uid:'04ffffffffffff'})).body.code,'nfc_tag_not_allowed');
 assert.equal((await f.call('/checkin-v2',{...p,nfc_token:'0'.repeat(64)})).body.code,'nfc_tag_not_allowed');
 assert.equal((await f.call('/checkin-v2',p)).status,200);
 assert.equal((await f.call('/checkin-v2',p)).status,200);
 assert.equal(f.points('a'),1);
 assert.equal(f.sql.prepare('SELECT count(*) AS n FROM nfc_tag_reads').get().n,1);
 assert.equal((await f.call('/checkin-v2',{...p,request_id:'nfc2',device_id:'b'})).body.code,'checkin_pending_review');
 assert.equal(f.points('b'),0);
 assert.equal((await f.call('/checkin-v2',f.payload('a','qr1',t0))).status,409);
 const list=await f.call('/admin/nfc-tags',undefined,t0,{admin:true});
 assert.equal(list.body.tags[0].enabled,1);
 assert.equal('token' in list.body.tags[0],false);
 assert.equal('token_hash' in list.body.tags[0],false);
 assert.equal((await f.call('/admin/nfc-tags',{uid,action:'update',enabled:0},t0,{admin:true})).status,200);
 assert.equal((await f.call('/checkin-v2',{...p,device_id:'c',request_id:'nfc3',nfc_counter:'000002'})).body.code,'nfc_tag_not_allowed');
});
test('NFC works after cutoff; token rotation disables tag and rejects old token',async()=>{
 const f=fixture(),uid='04aabbccddeeff';f.env.NFC_CHECKIN_ENABLED='1';
 const create=await f.call('/admin/nfc-tags',{uid,action:'register'},cutoff,{admin:true});
 const old=create.body.token;
 assert.equal((await f.call('/admin/nfc-tags',{uid,action:'register'},cutoff,{admin:true})).status,409);
 const rotated=await f.call('/admin/nfc-tags',{uid,action:'rotate'},cutoff,{admin:true});
 assert.equal(rotated.status,200);assert.notEqual(rotated.body.token,old);
 assert.equal((await f.call('/admin/nfc-tags',{uid,action:'update',enabled:1},cutoff,{admin:true})).status,200);
 const p=f.payload('d','r',cutoff,{checkin_method:'nfc',nfc_uid:uid,nfc_counter:'abcdef',nfc_token:old,nfc_source:'android_webnfc'});
 assert.equal((await f.call('/checkin-v2',p,cutoff)).body.code,'nfc_tag_not_allowed');
 assert.equal((await f.call('/checkin-v2',{...p,nfc_token:rotated.body.token},cutoff)).status,200);
 assert.equal(f.points('d'),1);
});

const launchJst = '2026-12-27T11:00:00+09:00';
const launch = '2026-12-27T02:00:00.000Z';
const beforeLaunch = '2026-12-27T01:59:59.999Z';
const feed = {days:['2026-12-27','2026-12-28','2027-01-31','2027-02-01','2027-03-01']};
async function enabledTag(f){
 const uid='04aabbccddeeff';
 const res=await f.call('/admin/nfc-tags',{uid,action:'register'},t0,{admin:true});
 assert.equal(res.status,200);
 assert.equal((await f.call('/admin/nfc-tags',{uid,action:'update',enabled:1},t0,{admin:true})).status,200);
 return {checkin_method:'nfc',nfc_uid:uid,nfc_counter:'000002',nfc_token:res.body.token,nfc_source:'ios_reader'};
}
function assertPaused(r){
 assert.equal(r.status,503);
 assert.equal(r.body.code,'nfc_not_enabled');
 assert.equal(r.body.retryable,true);
 assert.equal(r.body.ok,false);
}
test('NFC: missing/invalid/too-early settings and non-string flags fail closed with an active tag',async()=>{
 const f=fixture(), tag=await enabledTag(f), p=f.payload('a','new',t0,tag);
 for (const [flag,start] of [
   ['1',undefined],['1',''],['1',0],['1','2026-12-27T10:59:59+09:00'],
   ['1','2027-01-01'],['1','2026-12-27T02:00:00Z'],['1','2026-12-27T11:00:00+09:00 '],
   ['1','2026-12-31T24:00:00+09:00'],['1','2027-01-00T11:00:00+09:00'],
   [1,launchJst],['true',launchJst],['0',launchJst],[undefined,launchJst]
 ]){
   Object.assign(f.env,{NFC_CHECKIN_ENABLED:flag,NFC_CHECKIN_START_JST:start});
   const policy=(await f.call('/checkin-policy',{device_id:'a'})).body;
   assert.equal(policy.nfc_enabled,false);
   assert.equal(policy.qr_allowed,true);
   assertPaused(await f.call('/checkin-v2',p));
 }
 f.env.NFC_CHECKIN_ENABLED='1';
 f.env.NFC_CHECKIN_START_JST='2027-02-29T09:00:00+09:00';
 assert.equal((await f.call('/checkin-policy',{device_id:'a'},'2027-03-05T00:00:00Z')).body.nfc_enabled,false);
 assert.equal(f.points('a'),0);
 assert.equal(f.sql.prepare('SELECT count(*) AS n FROM nfc_tag_reads').get().n,0);
});
test('NFC: both server receipt and scan must reach 11:00 JST; QR stays open',async()=>{
 const f=fixture(),tag=await enabledTag(f);
 Object.assign(f.env,{NFC_CHECKIN_ENABLED:'1',NFC_CHECKIN_START_JST:launchJst});
 const pre=(await f.call('/checkin-policy',{device_id:'a'},beforeLaunch)).body;
 assert.equal(pre.nfc_enabled,false);
 assert.equal(pre.qr_allowed,true);
 // Even within the usual five-minute future tolerance, client time cannot open the gate.
 assertPaused(await f.call('/checkin-v2',f.payload('a','n',launch,tag),beforeLaunch,feed));
 assert.equal((await f.call('/checkin-v2',f.payload('b','qr',beforeLaunch),beforeLaunch,feed)).status,200);
 assert.equal(f.points('b'),1);
 const open=(await f.call('/checkin-policy',{device_id:'a'},launch)).body;
 assert.equal(open.nfc_enabled,true);
 assert.equal(open.qr_allowed,true);
 const early=await f.call('/checkin-v2',f.payload('a','old',beforeLaunch,tag),launch,feed);
 assert.equal(early.status,403);
 assert.equal(early.body.code,'nfc_before_start');
 assert.equal(f.points('a'),0);
 assert.equal((await f.call('/checkin-v2',f.payload('a','n',launch,tag),launch,feed)).status,200);
 assert.equal(f.points('a'),1);
 assert.equal(f.sql.prepare('SELECT count(*) AS n FROM nfc_tag_reads').get().n,1);
});
test('NFC: a later opt-in start is respected independently of the QR cutoff',async()=>{
 const f=fixture(),tag=await enabledTag(f);
 Object.assign(f.env,{NFC_CHECKIN_ENABLED:'1',NFC_CHECKIN_START_JST:'2027-03-01T11:00:00+09:00'});
 const policy=(await f.call('/checkin-policy',{device_id:'a'},cutoff)).body;
 assert.equal(policy.nfc_enabled,false);
 assert.equal(policy.qr_allowed,false);
 assertPaused(await f.call('/checkin-v2',f.payload('a','n',cutoff,tag),cutoff,feed));
 const opening='2027-03-01T02:00:00Z';
 assert.equal((await f.call('/checkin-v2',f.payload('a','n2',opening,tag),opening,feed)).status,200);
 assert.equal(f.points('a'),1);
});
test('NFC: manual stop holds even older reads without award, receipt or review; replay and restart are idempotent',async()=>{
 const f=fixture(),tag=await enabledTag(f), payload=f.payload('a','a1',launch,tag);
 Object.assign(f.env,{NFC_CHECKIN_ENABLED:'1',NFC_CHECKIN_START_JST:launchJst});
 assert.equal((await f.call('/checkin-v2',payload,launch,feed)).status,200);
 f.env.NFC_CHECKIN_ENABLED='0';
 const later='2026-12-27T03:00:00Z';
 assert.equal((await f.call('/checkin-policy',{device_id:'b'},later)).body.nfc_enabled,false);
 assert.equal((await f.call('/checkin-v2',payload,later,feed)).status,200);
 assert.equal(f.points('a'),1);
 for(const source of ['ios_reader','ios_background','android_webnfc']){
   const p=f.payload('b','b1',launch,{...tag,nfc_counter:'000003',nfc_source:source});
   assertPaused(await f.call('/checkin-v2',p,later,{feedError:true}));
 }
 assert.equal(f.points('b'),0);
 assert.equal(f.sql.prepare('SELECT count(*) AS n FROM checkin_pending_reviews').get().n,0);
 assert.equal(f.sql.prepare('SELECT count(*) AS n FROM nfc_tag_reads').get().n,1);
 assert.equal((await f.call('/checkin-v2',f.payload('c','qr',later),later,feed)).status,200);
 f.env.NFC_CHECKIN_ENABLED='1';
 const held=f.payload('b','b1',launch,{...tag,nfc_counter:'000003',nfc_source:'android_webnfc'});
 assert.equal((await f.call('/checkin-v2',held,later,feed)).status,200);
 assert.equal((await f.call('/checkin-v2',held,later,feed)).status,200);
 assert.equal(f.points('b'),1);
 assert.equal(f.sql.prepare('SELECT count(*) AS n FROM nfc_tag_reads').get().n,2);
});

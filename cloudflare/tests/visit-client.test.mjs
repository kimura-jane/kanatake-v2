import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
const queueScript=readFileSync(new URL('../../www/checkin-offline.js',import.meta.url),'utf8');
const visitScript=readFileSync(new URL('../../www/visit-nfc.js',import.meta.url),'utf8');
const KEY='kanatake_pending_checkins_v1';
const memory=()=>{const data=new Map();return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};};
function queue(storage=memory(),online=true,responder=()=>{throw Error('unexpected fetch')}){
 const window={},navigator={onLine:online},posts=[];
 const context=vm.createContext({window,navigator,localStorage:storage,crypto:{randomUUID},Date,AbortController,setTimeout,clearTimeout,
  fetch:async(url,options)=>{assert.equal(url,'https://kanatake-api.la-kofu.workers.dev/checkin-v2');const body=JSON.parse(options.body);posts.push(body);return responder(body);}});
 vm.runInContext(queueScript,context);
 return {api:window.KanatakeOfflineCheckin,storage,navigator,posts};
}
function response(status,data){return {status,ok:status>=200&&status<300,json:async()=>data};}
const legacy=(id,day)=>({id,device_id:'device1',qr_data:'arbitrary QR',scanned_at:day+'T03:00:00.000Z',scanned_date_jst:day,spot_name:'',status:'pending'});
const nfc={device_id:'device1',checkin_method:'nfc',nfc_uid:'04aabbccddeeff',nfc_counter:'000123',nfc_token:'a'.repeat(64),nfc_source:'android_webnfc'};
test('legacy offline queue remains readable; QR payload remains arbitrary',async()=>{
 const storage=memory();storage.setItem(KEY,JSON.stringify({revision:1,records:[legacy('old','2026-12-14')]}));
 const q=queue(storage,true,()=>response(200,{ok:true,current_points:1}));
 assert.equal((await q.api.pendingRecords())[0].id,'old');
 const result=await q.api.flush();
 assert.equal(q.posts[0].qr_data,'arbitrary QR');assert.equal(q.posts[0].checkin_method,'qr');
 assert.equal(result.confirmed.length,1);assert.equal((await q.api.pendingRecords()).length,0);
});
test('NFC payload is persisted offline with same storage key and recovered after reload',async()=>{
 const storage=memory(),q=queue(storage,false);
 const r=await q.api.enqueue(nfc);assert.ok(r.record.id);
 assert.equal((await q.api.flush()).pending,1);assert.equal(q.posts.length,0);
 const reloaded=queue(storage,true,()=>response(200,{ok:true,current_points:5}));
 assert.equal((await reloaded.api.pendingRecords())[0].nfc_uid,nfc.nfc_uid);
 assert.equal((await reloaded.api.flush()).confirmed.length,1);
 assert.equal(reloaded.posts[0].nfc_token,nfc.nfc_token);assert.equal(reloaded.posts[0].qr_data,'');
 assert.equal((await reloaded.api.pendingRecords()).length,0);
});
test('review state does not block later submissions and later approval removes it',async()=>{
 const storage=memory();storage.setItem(KEY,JSON.stringify({revision:1,records:[legacy('old','2026-12-13'),legacy('next','2026-12-14')]}));
 let approved=false;
 const q=queue(storage,true,b=>b.request_id==='old'&&!approved?response(202,{ok:false,code:'checkin_pending_review'}):response(200,{ok:true,current_points:1}));
 const result=await q.api.flush();
 assert.equal(result.reviewCount,1);assert.equal(result.confirmed.length,1);assert.equal(q.posts.length,2);
 assert.equal((await q.api.pendingRecords())[0].status,'review');
 approved=true;
 assert.equal((await q.api.flush()).confirmed.length,1);assert.equal((await q.api.pendingRecords()).length,0);
});
test('invalid NFC does not enqueue; same-method duplicate preserves original request',async()=>{
 const q=queue(memory(),false);
 await assert.rejects(q.api.enqueue({...nfc,nfc_token:'bad'}));
 const a=await q.api.enqueue(nfc),b=await q.api.enqueue(nfc);
 assert.equal(b.duplicate,true);assert.equal(a.record.id,b.record.id);assert.equal((await q.api.pendingRecords()).length,1);
});
test('only the exact tag URL, mirror syntax and matching physical UID are accepted',()=>{
 const elements=new Map(),document={hidden:false,addEventListener(){},getElementById(id){if(!elements.has(id))elements.set(id,{addEventListener(){},dataset:{}});return elements.get(id);}};
 const window={addEventListener(){}};
 vm.runInContext(visitScript,vm.createContext({window,document,URL,URLSearchParams,Date}));
 const parse=window.KanatakeVisit.parseTagUrl;
 const url='https://kimura-jane.github.io/kanatae-app/nfc/#k='+nfc.nfc_token+'&m=04AABBCCDDEEFFx000123';
 const p=parse(url,'04:AA:BB:CC:DD:EE:FF','android_webnfc');
 assert.equal(p.nfc_uid,nfc.nfc_uid);assert.equal(p.nfc_counter,nfc.nfc_counter);
 assert.equal(parse(url,'04:AA:BB:CC:DD:EE:00','android_webnfc'),null);
 assert.equal(parse(url,'','android_webnfc'),null);
 assert.equal(parse(url.replace('kimura-jane.github.io','example.org'),'','ios_background'),null);
 assert.equal(parse(url+'&k='+nfc.nfc_token,'','ios_background'),null);
 assert.equal(parse(url,'','ios_background').nfc_uid,nfc.nfc_uid);
});

test('NFC-only pause keeps the original receipt across reload without blocking QR',async()=>{
 const storage=memory();
 const q=queue(storage,true,p=>p.checkin_method==='nfc'
   ? response(503,{ok:false,code:'nfc_not_enabled',retryable:true})
   : response(200,{ok:true,current_points:12}));
 const first=await q.api.enqueue(nfc);
 const qr=await q.api.enqueue({device_id:nfc.device_id,qr_data:'QR'});
 const held=await q.api.flush();
 assert.equal(held.pending,1);assert.equal(held.rejected.length,0);
 assert.equal(held.confirmed[0]?.id,qr.record.id);
 const retry=queue(storage,true,()=>response(409,{error:'already checked in today'}));
 const [record]=await retry.api.pendingRecords();
 assert.equal(record.id,first.record.id);assert.equal(record.status,'pending');
 assert.equal(record.nfc_token,nfc.nfc_token);
 assert.equal((await retry.api.flush()).already.length,1);
 assert.equal(retry.posts[0].request_id,first.record.id);
 assert.equal((await retry.api.pendingRecords()).length,0);
});
test('general 503 still suspends the flush without touching the queue',async()=>{
 const q=queue(memory(),true,()=>response(503,{ok:false,code:'maintenance',retryable:true}));
 await q.api.enqueue(nfc);
 await q.api.enqueue({device_id:nfc.device_id,qr_data:'QR'});
 assert.equal((await q.api.flush()).pending,2);
 assert.equal(q.posts.length,1);
});

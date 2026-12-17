// Node 24. Tests the generated Worker and SQL in memory, never Cloudflare.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const scratch = mkdtempSync(join(tmpdir(),'kanatake-stage-routes-'));
const bundle = join(scratch,'bundle');
try {
  const workerLinks = process.argv[2] === '--worker-links';
  execFileSync(process.execPath,[fileURLToPath(new URL('prepare-nfc-staging.mjs',import.meta.url)),bundle,randomUUID(),
    ...(workerLinks ? ['--worker-links'] : [])]);
  const {default:worker}=await import(pathToFileURL(join(bundle,'entry.mjs')));
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON;');
    for(const path of readdirSync(join(bundle,'migrations')).sort())
      db.exec(readFileSync(join(bundle,'migrations',path),'utf8'));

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
    const host = 'https://kanatake-nfc-staging.la-kofu.workers.dev';
    const pending = '/admin/checkin-pending-reviews';
    const resolve = pending + '/resolve';
    env.ASSETS={async fetch(){return new Response(readFileSync(join(bundle,'assets/admin.html'),'utf8'),{headers:{'Content-Type':'text/html'}});}};
    const authorization = 'Bearer ' + env.ADMIN_PASSWORD;
    const send = (path,{headers={},body,method=body?'POST':'GET',origin=host,bindings=env}={}) => worker.fetch(
      new Request(origin+path,{method,headers:{'Content-Type':'application/json',...headers},body:body&&JSON.stringify(body)}),bindings);
    const now = new Date().toISOString();
    const day = new Date(Date.now()+9*3600000).toISOString().slice(0,10);
    const ids = ['stage-accept','stage-reject'];
    const insert = db.prepare('INSERT INTO checkin_pending_reviews(request_id,device_id,scanned_at,scanned_date_jst,reason) VALUES(?,?,?,?,?)');
    for(const id of ids) insert.run(id,id,now,day,'schedule_unavailable');
    const num = sql => db.prepare(sql).get().n;
    const noBindings = new Proxy({}, {get(){throw Error('Public link routes must not read any bindings');}});
    const aasaPath = '/.well-known/apple-app-site-association';
    const landingPath = '/kanatae-app/nfc/staging/';
    if (workerLinks) {
      const aasa = await send(aasaPath,{bindings:noBindings});
      assert.equal(aasa.status,200);
      assert.equal(aasa.headers.get('content-type'),'application/json');
      assert.equal(aasa.headers.get('location'),null);
      assert.deepEqual(await aasa.json(),{applinks:{details:[{appIDs:['749U79F98B.com.kanatake.app.nfcstaging'],components:[{'/':landingPath}]}]}});
      const head = await send(aasaPath,{method:'HEAD',bindings:noBindings});
      assert.equal(head.status,200);
      assert.equal(await head.text(),'');
      const landing = await send(landingPath,{bindings:noBindings});
      assert.equal(landing.status,200);
      assert.match(landing.headers.get('content-type'),/^text\/html/);
      assert.equal(landing.headers.get('location'),null);
      assert.equal(landing.headers.get('referrer-policy'),'no-referrer');
      assert.match(await landing.text(),/ストアが開かないとき/);
      for(const path of [aasaPath,landingPath]) {
        assert.equal((await send(path,{method:'POST', bindings:noBindings})).status,405);
        assert.equal((await send(path,{origin:'https://kanatake-api.la-kofu.workers.dev',bindings:noBindings})).status,403);
      }
    } else {
      assert.equal((await send(aasaPath,{bindings:noBindings})).status,404);
      assert.equal((await send(landingPath,{bindings:noBindings})).status,404);
    }
    // Deployment identity alone is not DB readiness; the real client route proves readiness.
    assert.equal((await send('/')).status,200);
    assert.equal((await send('/checkin-policy',{body:{device_id:'stage-health'}})).status,200);
    const adminPage = await send('/admin.html');
    assert.equal(adminPage.status,200);
    assert.equal(adminPage.headers.get('cache-control'),'no-store');
    assert.match(adminPage.headers.get('content-security-policy'),/connect-src 'self'/);
    const html=await adminPage.text();
    assert.ok(html.includes(pending) && html.includes(resolve));
    assert.equal((await send(pending)).status,401);
    const list = await send(pending,{headers:{authorization}});
    assert.equal(list.status,200);
    assert.equal(list.headers.get('cache-control'),'no-store');
    assert.deepEqual((await list.json()).reviews.map(r=>r.request_id).sort(),ids);

    const body={request_id:ids[0],action:'approve'};
    assert.equal((await send(resolve,{headers:{origin:host},body})).status,401);
    assert.equal((await send(resolve,{headers:{authorization,origin:'https://other.invalid'},body})).status,403);
    assert.equal((await send(resolve,{headers:{authorization},body})).status,403);
    assert.equal((await send(resolve,{origin:'https://kanatake-nfc-staging.unrelated.workers.dev',headers:{authorization,origin:host},body})).status,403);
    assert.equal((await send(resolve,{headers:{authorization,origin:host},body,bindings:{...env,STAGE_DB:{prepare(){throw Error('missing guard');}}}})).status,503);
    assert.equal((await send('/admin/add-points',{headers:{authorization,origin:host},body:{device_id:'stage-accept',points:1}})).status,404);
    assert.equal((await send(pending,{headers:{authorization,origin:host},body})).status,404);
    assert.equal(num('SELECT count(*) AS n FROM stamp_points'),0);
    assert.equal(num("SELECT count(*) AS n FROM checkin_pending_reviews WHERE status='pending'"),2);

    const approved = await send(resolve,{headers:{authorization,origin:host},body});
    assert.equal(approved.status,200);
    assert.equal(approved.headers.get('cache-control'),'no-store');
    assert.equal((await approved.json()).current_points,1);
    assert.equal((await send(resolve,{headers:{authorization,origin:host},body})).status,409);
    const rejected = await send(resolve,{headers:{authorization,origin:host},body:{request_id:ids[1],action:'reject'}});
    assert.equal(rejected.status,200);
    assert.equal((await rejected.json()).status,'rejected');
    assert.equal(num('SELECT count(*) AS n FROM checkin_logs'),1);
    assert.equal(num("SELECT count(*) AS n FROM checkin_pending_reviews WHERE status='pending'"),0);
    console.log('PASS: dedicated host and DB guard; authenticated same-origin approval/rejection; fail-closed access; no admin HTTP caching.');
  } finally { db.close(); }
} finally { rmSync(scratch,{recursive:true}); }

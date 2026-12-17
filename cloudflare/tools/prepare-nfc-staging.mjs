const ENTRY = "import worker from './worker-nfc-review.mjs';\n\nconst admin = new Map([\n  ['/admin/reviews', ['GET']],\n  ['/admin/nfc-tags', ['GET','POST']],\n  ['/admin/qr-allowed-devices', ['GET','POST']],\n  ['/admin/checkin-pending-reviews', ['GET']],\n  ['/admin/checkin-pending-reviews/resolve', ['POST']]\n]);\nconst client = new Set(['/devices','/points','/checkin-policy','/checkin-v2','/checkin-history']);\nconst locked = () => Response.json({error:'NFC staging database is not configured'},{status:503});\nexport default {\n  async fetch(request, env) {\n    const url = new URL(request.url);\n    if (!['localhost','127.0.0.1','kanatake-nfc-staging.la-kofu.workers.dev'].includes(url.hostname))\n      return new Response('Staging host required',{status:403});\n    if (url.pathname === '/admin.html' && request.method === 'GET') {\n      const asset = await env.ASSETS.fetch(request);\n      const h = new Headers(asset.headers);\n      h.set('Cache-Control','no-store');\n      h.set('Content-Security-Policy',\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\");\n      return new Response(asset.body,{headers:h,status:asset.status});\n    }\n    if (url.pathname === '/' && request.method === 'GET')\n      return Response.json({service:'kanatake-nfc-staging',production:false},{headers:{'Cache-Control':'no-store'}});\n    const adminMethods = admin.get(url.pathname);\n    if (adminMethods ? !adminMethods.includes(request.method) : !client.has(url.pathname))\n      return new Response('Not found',{status:404});\n    // A production D1 accidentally attached as STAGE_DB stays read-only:\n    // only the dedicated empty sandbox is initialized with this marker.\n    try {\n      const { purpose } = await env.STAGE_DB.prepare('SELECT purpose FROM kanatake_stage_guard WHERE id=1').first() ?? {};\n      if (purpose !== 'nfc-staging-only') return locked();\n    } catch { return locked(); }\n    if (adminMethods && request.method === 'POST' && request.headers.get('Origin') !== url.origin)\n      return new Response('Same origin required',{status:403});\n    const response = await worker.fetch(request,{DB:env.STAGE_DB,ADMIN_PASSWORD:env.ADMIN_PASSWORD,NFC_CHECKIN_ENABLED:'1'});\n    if (!adminMethods) return response;\n    const headers = new Headers(response.headers);\n    headers.set('Cache-Control','no-store');\n    return new Response(response.body,{headers,status:response.status});\n  }\n};\n";
const SCHEMA = "CREATE TABLE devices(device_id TEXT PRIMARY KEY,created_at TEXT DEFAULT(datetime('now')),welcome_coupon_used INTEGER DEFAULT 0,birth_month INTEGER,birthday_coupon_used_year INTEGER);\nCREATE TABLE stamp_points(device_id TEXT PRIMARY KEY,current_points INTEGER DEFAULT 0,total_redeemed INTEGER DEFAULT 0,megami_coupon_active INTEGER DEFAULT 0);\nCREATE TABLE checkin_claims_v2(request_id TEXT PRIMARY KEY,device_id TEXT NOT NULL,checkin_date_jst TEXT NOT NULL,attempt_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT(datetime('now')),UNIQUE(device_id,checkin_date_jst));\nCREATE TABLE checkin_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,device_id TEXT NOT NULL,location_id INTEGER NOT NULL,checked_in_at TEXT DEFAULT(datetime('now')),spot_name TEXT DEFAULT '');\nCREATE TABLE coupon_operations_v1(id INTEGER PRIMARY KEY AUTOINCREMENT,device_id TEXT NOT NULL,operation TEXT NOT NULL,request_id TEXT NOT NULL,coupon_generation INTEGER NOT NULL,attempt_id TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT(datetime('now')),UNIQUE(device_id,operation,request_id));\nCREATE TABLE reviews(id INTEGER PRIMARY KEY AUTOINCREMENT,device_id TEXT NOT NULL,nickname TEXT NOT NULL,body TEXT NOT NULL,approved INTEGER DEFAULT 0,owner_reply TEXT,owner_reply_at TEXT,created_at TEXT DEFAULT(datetime('now')));";

// Build a dedicated staging artifact. No Cloudflare commands are run by this script.
// node cloudflare/tools/prepare-nfc-staging.mjs <new-output-dir> <staging-D1-uuid> [--worker-links]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const [outArg, dbId, mode, ...extra] = process.argv.slice(2);
const withWorkerLinks = mode === '--worker-links';
if (!outArg || (mode !== undefined && !withWorkerLinks) || extra.length || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(dbId ?? ''))
  throw Error('Pass a new output directory and the dedicated staging D1 UUID.');
const out = resolve(outArg);
const source = path => readFile(new URL(path,import.meta.url),'utf8');
function replaceOnce(s, old, update) {
  if (s.split(old).length !== 2) throw Error('Staging wiring changed; inspect the current source before retrying.');
  return s.replace(old,update);
}
let admin = await source('../../www/admin.html');
admin = replaceOnce(admin,'const API_BASE = "https://kanatake-api.la-kofu.workers.dev";','const API_BASE = "";');
admin = admin.replace(/<script src="sales-(?:config|admin)\.js"><\/script>/g,'');
admin = replaceOnce(admin,'<body>','<body><p role="status" style="padding:.7em;background:#ffdf99;color:#221">検証専用：本番のパスワードやデータは使わないでください</p>');
let worker = await source('../worker-nfc-review.mjs');
// Only the generated sandbox simulates today's event. Production schedule logic is unchanged.
worker = replaceOnce(worker,'const schedule=await scheduleState(dayJst);','const schedule=dayJst===getJstDate(new Date(receivedAt))?"open":"not_listed";');
const mig1 = await source('../migration-nfc-review.sql');
const mig2 = await source('../migration-nfc-credentials.sql');
let entry = ENTRY;
if (withWorkerLinks) {
  entry = replaceOnce(entry, "import worker from './worker-nfc-review.mjs';",
    "import worker from './worker-nfc-review.mjs';\nimport { stagingNfcLinks } from './staging-link-http.mjs';");
  entry = replaceOnce(entry, "    if (url.pathname === '/admin.html'",
    "    const links = stagingNfcLinks(request, url);\n    if (links) return links;\n    if (url.pathname === '/admin.html'");
}
const config = {
  name:'kanatake-nfc-staging', main:'entry.mjs', compatibility_date:'2026-12-16',
  workers_dev:true, preview_urls:false,
  assets:{directory:'./assets',binding:'ASSETS',run_worker_first:true,html_handling:'none'},
  d1_databases:[{binding:'STAGE_DB',database_name:'kanatake-nfc-staging',database_id:dbId,migrations_dir:'migrations'}]
};
await mkdir(out);
await mkdir(resolve(out,'assets'));
await mkdir(resolve(out,'migrations'));
await Promise.all([
  writeFile(resolve(out,'wrangler.jsonc'),JSON.stringify(config,null,2)+'\n'),
  writeFile(resolve(out,'entry.mjs'),entry),
  ...(withWorkerLinks ? [source('./staging-link-http.mjs').then(s => writeFile(resolve(out,'staging-link-http.mjs'),s))] : []),
  writeFile(resolve(out,'worker-nfc-review.mjs'),worker),
  writeFile(resolve(out,'assets/admin.html'),admin),
  writeFile(resolve(out,'migrations/0001_empty_sandbox.sql'),SCHEMA+'\n'+mig1+'\n'+mig2),
  // Apply only after creating a NEW named D1. These tables deliberately omit IF NOT EXISTS
  // in the first schema; trying to bootstrap an existing app DB fails before the marker.
  writeFile(resolve(out,'migrations/0002_staging_marker.sql'),"CREATE TABLE kanatake_stage_guard (id INTEGER PRIMARY KEY CHECK(id=1), purpose TEXT NOT NULL);\nINSERT INTO kanatake_stage_guard VALUES (1,'nfc-staging-only');\n")
]);
console.log('NFC staging files prepared; no Cloudflare resources have been changed.');

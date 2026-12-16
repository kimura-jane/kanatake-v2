// Run with Node 24 and Playwright: node cloudflare/tools/verify-nfc-admin-browser.mjs
// All traffic is intercepted; all rows and credentials are disposable.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import worker from '../worker-nfc-review.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys=ON; CREATE TABLE devices(device_id TEXT PRIMARY KEY); CREATE TABLE checkin_claims_v2(request_id TEXT PRIMARY KEY); CREATE TABLE checkin_logs(device_id TEXT,checked_in_at TEXT); CREATE TABLE reviews(created_at TEXT);');
for (const path of ['../migration-nfc-review.sql','../migration-nfc-credentials.sql'])
  db.exec(readFileSync(new URL(path, import.meta.url), 'utf8'));
function statement(query, args = []) {
  const execute = () => {
    const s = db.prepare(query);
    if (/^\s*(SELECT|PRAGMA)\b|\bRETURNING\b/i.test(query)) return {results:s.all(...args)};
    return {results:[],meta:{changes:Number(s.run(...args).changes)}};
  };
  return {bind:(...v)=>statement(query,v),execute,first:async()=>execute().results[0]??null,all:async()=>execute(),run:async()=>execute()};
}
const env = {ADMIN_PASSWORD:randomUUID(),DB:{
  prepare:statement,
  async batch(items) {
    db.exec('BEGIN');
    try { const data=items.map(s=>s.execute()); db.exec('COMMIT'); return data; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }
}};
const origin = 'https://kanatake-test.invalid';
const html = readFileSync(new URL('../../www/admin.html', import.meta.url), 'utf8');
const prod = 'const API_BASE = "https://kanatake-api.la-kofu.workers.dev";';
assert.equal(html.split(prod).length,2);
const testHtml = html.replace(prod,'const API_BASE = "";');
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']});
try {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',d=>d.accept());
  await page.route('**/*',async route=>{
    const r=route.request(); const url=new URL(r.url());
    if(url.origin!==origin) return route.abort();
    if(url.pathname==='/admin.html') return route.fulfill({contentType:'text/html; charset=utf-8',body:testHtml});
    if(['/sales-config.js','/sales-admin.js'].includes(url.pathname)) return route.fulfill({contentType:'text/javascript',body:''});
    if(!url.pathname.startsWith('/admin/')) return route.fulfill({status:404,body:'Not found'});
    const response=await worker.fetch(new Request(r.url(),{method:r.method(),headers:r.headers(),body:r.postData()??undefined}),env);
    return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });

  await page.goto(origin+'/admin.html');
  await page.locator('#login-area input[type=password]').fill(env.ADMIN_PASSWORD);
  await page.locator('#login-btn').click();
  await page.locator('[data-tab=points]').click();
  const status=page.locator('#nfc-tag-list strong');
  const list=page.locator('#nfc-tag-list');
  await list.getByText('登録済みのタグはありません。',{exact:true}).waitFor();
  const uid='04abcdef123456';
  await page.locator('#nfc-tag-uid').fill('04:AB:CD:EF:12:34:56');
  await page.locator('#nfc-tag-label').fill('ブラウザー検証専用');
  await page.locator('#nfc-tag-register').click();
  await list.getByText('UID: '+uid,{exact:true}).waitFor();
  assert.equal(await status.textContent(),'停止中');
  const field=page.locator('#nfc-tag-token');
  const first=await field.inputValue();
  const digest=s=>createHash('sha256').update(s).digest('hex');
  assert.match(first,/^[a-f0-9]{64}$/);
  assert.equal(db.prepare('SELECT token_hash FROM nfc_tag_credentials WHERE uid=?').get(uid).token_hash,digest(first));
  await page.locator('#nfc-tag-hide').click();
  assert.equal(await field.inputValue(),'');
  await list.getByRole('button',{name:'有効にする',exact:true}).click();
  await status.filter({hasText:/^有効$/}).waitFor();
  await list.getByRole('button',{name:'停止する',exact:true}).click();
  await status.filter({hasText:/^停止中$/}).waitFor();
  await list.getByRole('button',{name:'キー再発行',exact:true}).click();
  await page.locator('#nfc-tag-msg').filter({hasText:'キーを発行しました。タグは停止中です。'}).waitFor();
  const second=await field.inputValue();
  assert.match(second,/^[a-f0-9]{64}$/);
  assert.notEqual(second,first);
  assert.equal(db.prepare('SELECT token_hash FROM nfc_tag_credentials WHERE uid=?').get(uid).token_hash,digest(second));
  assert.equal(await status.textContent(),'停止中');
  assert.deepEqual(errors,[]);
  console.log('NFC admin browser test: login, issue, hide, enable, disable, rotate all passed. No production access.');
} finally {
  await browser.close();
  db.close();
}

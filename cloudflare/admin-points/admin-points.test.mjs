import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import vm from "node:vm";
const extension=readFileSync(new URL("./admin-points-extension.js",import.meta.url),"utf8");
const migration=readFileSync(new URL("./migration-admin-points.sql",import.meta.url),"utf8");
function setup({manualTime=true}={}) {
  const sql=new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE devices(device_id TEXT PRIMARY KEY);
    CREATE TABLE stamp_points(device_id TEXT PRIMARY KEY,current_points INTEGER,total_redeemed INTEGER DEFAULT 0,megami_coupon_active INTEGER DEFAULT 0);
    CREATE TABLE checkin_claims_v2(request_id TEXT PRIMARY KEY,device_id TEXT,checkin_date_jst TEXT,attempt_id TEXT,created_at TEXT,UNIQUE(device_id,checkin_date_jst));
    CREATE TABLE checkin_logs(id INTEGER PRIMARY KEY,device_id TEXT,spot_name TEXT,checked_in_at TEXT);
    CREATE TABLE admin_point_grants(request_id TEXT PRIMARY KEY,device_id TEXT,points INTEGER,attempt_id TEXT${manualTime?",created_at TEXT":""});`);
  sql.exec(migration);sql.exec(migration);
  const db={prepare(query){
    const statement=sql.prepare(query);
    const toPrepared=values=>({all:async()=>({results:statement.all(...values)}),_run:()=>statement.columns().length?{results:statement.all(...values)}:(statement.run(...values),{results:[]})});
    return {...toPrepared([]),bind:(...values)=>toPrepared(values)};
  },async batch(statements){sql.exec("BEGIN");try{const result=statements.map(s=>s._run());sql.exec("COMMIT");return result;}catch(e){sql.exec("ROLLBACK");throw e;}}};
  // 固定時刻 JST 2026-12-21 17時、SQLiteの操作台帳の時刻は fixture の実時計。
  class Clock extends Date {static now(){return Date.parse("2026-12-21T08:00:00Z");}}
  const original={fetch:async()=>new Response("original")};
  vm.runInNewContext(extension,{src_default:original,Response,URL,Date:Clock,crypto});
  const env={DB:db,ADMIN_PASSWORD:"test-password"};
  const req=async(path,body,auth="Bearer test-password")=>{
    const headers={};if(auth!==null)headers.Authorization=auth;if(body!==undefined)headers["Content-Type"]="application/json";
    const response=await original.fetch(new Request("https://unit.invalid"+path,{method:body===undefined?"GET":"POST",headers,...(body!==undefined?{body:JSON.stringify(body)}:{})}),env);
    return {status:response.status,body:await response.json()};
  };
  const device=(id,points)=>{sql.prepare("INSERT INTO devices VALUES(?)").run(id);sql.prepare("INSERT INTO stamp_points VALUES(?,?,2,1)").run(id,points);};
  const visit=(rid,id,day,received,scan,spot="店")=>{sql.prepare("INSERT INTO checkin_claims_v2 VALUES(?,?,?,?,?)").run(rid,id,day,"attempt",received);sql.prepare("INSERT INTO checkin_logs(device_id,spot_name,checked_in_at) VALUES(?,?,?)").run(id,spot,scan);};
  const balance=id=>sql.prepare("SELECT current_points FROM stamp_points WHERE device_id=?").get(id).current_points;
  const adjust=(id,rid,delta,expected,reason="調整")=>req("/admin/points-adjust",{device_id:id,request_id:rid,delta,expected_points:expected,reason});
  return {sql,db,env,original,req,device,visit,balance,adjust};
}
test("admin endpoints reject unauthenticated requests; unrelated routes delegate unchanged",async()=>{
  const f=setup();assert.equal((await f.req("/admin/points-today",undefined,null)).status,401);
  assert.equal((await f.req("/admin/points-adjust",{}, "Bearer wrong")).status,401);
  f.env.ADMIN_PASSWORD="";assert.equal((await f.req("/admin/points-today")).status,503);
  assert.equal(await (await f.original.fetch(new Request("https://unit.invalid/checkin-policy"),f.env)).text(),"original");
});
test("JST boundary, delayed offline claim, manual credits, current balance, no duplicate device",async()=>{
 const f=setup();f.device("a",12);f.device("b",4);f.device("c",7);f.device("d",9);
 f.visit("r1","a","2026-12-19","2026-12-20 15:00:00","2026-12-19 04:00:00","昨日以前");
 f.visit("r2","a","2026-12-21","2026-12-21 01:00:00","2026-12-21 01:00:00","本日");
 f.visit("r3","b","2026-12-20","2026-12-20 14:59:59","2026-12-20 04:00:00");
 f.visit("r4","c","2026-12-22","2026-12-21 15:00:00","2026-12-21 15:00:00");
 f.sql.prepare("INSERT INTO admin_point_grants VALUES(?,?,?,?,?)").run("grant","d",3,"attempt","2026-12-21 03:00:00");
 const {body,status}=await f.req("/admin/points-today");assert.equal(status,200);assert.equal(body.date_jst,"2026-12-21");
 assert.equal(body.device_count,2);assert.equal(body.total_added,5);assert.equal(body.devices[0].device_id,"d");
 assert.equal(body.devices[1].added_points,2);assert.equal(body.devices[1].current_points,12);assert.equal(body.devices[1].last_place,"本日");
});
test("no manual timestamp reports incomplete history, not invented zero",async()=>{
 const f=setup({manualTime:false});const r=await f.req("/admin/points-today");assert.equal(r.status,200);assert.equal(r.body.manual_history_available,false);
});
test("minus, replay, mismatched reuse, stale balance, zero, plus cap, audit and untouched history",async()=>{
 const f=setup();f.device("a",2);f.visit("r","a","2026-12-21","2026-12-21 01:00:00","2026-12-21 01:00:00");
 const a=await f.adjust("a","m1",-1,2);assert.equal(a.status,200);assert.equal(f.balance("a"),1);
 const replay=await f.adjust("a","m1",-1,2);assert.equal(replay.body.replayed,true);assert.equal(f.balance("a"),1);
 assert.equal((await f.adjust("a","m1",-1,2,"different")).status,409);
 assert.equal((await f.adjust("a","m2",-1,2)).status,409);assert.equal(f.balance("a"),1);
 assert.equal((await f.adjust("a","m3",-1,1)).status,200);
 assert.equal((await f.adjust("a","m4",-1,0)).status,409);assert.equal(f.balance("a"),0);
 f.device("b",20);assert.equal((await f.adjust("b","p1",1,20)).status,409);
 assert.equal((await f.adjust("a","p2",1,0)).status,200);assert.equal(f.balance("a"),1);
 assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM checkin_logs").get().n,1);
 assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM checkin_claims_v2").get().n,1);
 assert.deepEqual({...f.sql.prepare("SELECT total_redeemed,megami_coupon_active FROM stamp_points WHERE device_id='a'").get()},{total_redeemed:2,megami_coupon_active:1});
 assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM admin_point_adjustments_v1").get().n,3);
 assert.equal((await f.req("/admin/points-today")).body.adjustments.length,3);
});
test("same expected balance in concurrent distinct requests only one modifies, DB failure rolls back",async()=>{
 const f=setup();f.device("a",1);
 const res=await Promise.all([f.adjust("a","r1",-1,1),f.adjust("a","r2",-1,1)]);
 assert.deepEqual(res.map(r=>r.status).sort(),[200,409]);assert.equal(f.balance("a"),0);
 f.device("b",4);f.sql.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON stamp_points WHEN NEW.device_id='b' BEGIN SELECT RAISE(ABORT,'test'); END;");
 assert.equal((await f.adjust("b","r3",-1,4)).status,503);assert.equal(f.balance("b"),4);
 assert.equal(f.sql.prepare("SELECT COUNT(*) n FROM admin_point_adjustments_v1 WHERE request_id='r3'").get().n,0);
});
test("invalid input cannot modify points, missing migration fails closed",async()=>{
 const f=setup();f.device("a",3);
 assert.equal((await f.adjust("a","r",2,3)).status,400);
 assert.equal((await f.adjust("a","r",-1,3,"  ")).status,400);
 f.sql.exec("DROP TABLE admin_point_adjustments_v1");
 assert.equal((await f.adjust("a","r",-1,3)).status,503);assert.equal(f.balance("a"),3);
});

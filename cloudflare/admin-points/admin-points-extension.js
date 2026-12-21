// 既存Workerの一番末尾に1回だけ追加する。既存のexportも削除しない。
{
  const previousFetch = src_default.fetch;
  const paths = new Set(["/admin/points-today", "/admin/points-adjust"]);
  const headers = {
    "Content-Type": "application/json", "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization"
  };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), {status, headers});
  const fail = (error, status, code, terminal = false) => reply({ok:false, error, code, terminal}, status);
  const sqlTime = ms => new Date(ms).toISOString().slice(0,19).replace("T"," ");

  async function today(db, now) {
    const day = new Date(now + 32400000).toISOString().slice(0,10);
    const start = Date.parse(day + "T00:00:00+09:00");
    const bounds = [sqlTime(start), sqlTime(start + 86400000)];
    // 付与時刻を使う。オフラインで昨日来店して今日同期した分も今日の加算。
    const columns = await db.prepare("PRAGMA table_info(admin_point_grants)").all();
    const manualAvailable = columns.results.some(c => c.name === "created_at");
    const manual = manualAvailable
      ? " UNION ALL SELECT device_id,points,'manual',datetime(created_at),'手動付与',NULL FROM admin_point_grants WHERE datetime(created_at)>=? AND datetime(created_at)<?"
      : "";
    const result = await db.batch([
      db.prepare(`WITH events(device_id, points, kind, event_at, place, visit_day) AS (
        SELECT c.device_id,1,'visit',datetime(c.created_at),
          (SELECT l.spot_name FROM checkin_logs l WHERE l.device_id=c.device_id AND date(l.checked_in_at,'+9 hours')=c.checkin_date_jst ORDER BY l.id DESC LIMIT 1),
          c.checkin_date_jst
        FROM checkin_claims_v2 c
        WHERE datetime(c.created_at)>=? AND datetime(c.created_at)<?
          AND EXISTS(SELECT 1 FROM checkin_logs l WHERE l.device_id=c.device_id AND date(l.checked_in_at,'+9 hours')=c.checkin_date_jst)
        ${manual}
        UNION ALL SELECT device_id,delta,'adjustment',datetime(created_at),'管理者補正',NULL
          FROM admin_point_adjustments_v1 WHERE delta=1 AND datetime(created_at)>=? AND datetime(created_at)<?
      ), ranked AS (
        SELECT *, ROW_NUMBER() OVER(PARTITION BY device_id ORDER BY event_at DESC,kind,COALESCE(place,''),COALESCE(visit_day,'')) AS rn FROM events
      ), grouped AS (
        SELECT device_id, SUM(points) AS added_points, SUM(CASE WHEN kind='visit' THEN points ELSE 0 END) AS visit_points,
          MAX(event_at) AS last_added_at, MAX(CASE WHEN rn=1 THEN place END) AS last_place,
          MAX(CASE WHEN rn=1 THEN visit_day END) AS last_visit_day FROM ranked GROUP BY device_id
      )
      SELECT g.*, p.current_points, COUNT(*) OVER() AS device_count, SUM(g.added_points) OVER() AS total_added
      FROM grouped g LEFT JOIN stamp_points p ON p.device_id=g.device_id
      ORDER BY g.last_added_at DESC,g.device_id LIMIT 500`).bind(...bounds,...(manualAvailable?bounds:[]),...bounds),
      db.prepare("SELECT device_id,delta,reason,points_before,points_after,created_at FROM admin_point_adjustments_v1 ORDER BY created_at DESC,request_id DESC LIMIT 50")
    ]);
    const rows = result[0].results;
    return reply({ok:true,date_jst:day,manual_history_available:manualAvailable,
      device_count:rows[0]?.device_count??0,total_added:rows[0]?.total_added??0,
      devices:rows.map(({device_count,total_added,...row})=>row),adjustments:result[1].results});
  }

  async function adjust(db, request) {
    let body;
    try { body=await request.json(); } catch { return fail("入力内容が不正です。",400,"ADM-PT-01",true); }
    const {device_id:id, request_id:rid, delta, expected_points:expected, reason:rawReason}=body??{};
    const reason=typeof rawReason==="string"?rawReason.trim():"";
    if(typeof id!=="string" || id!==id.trim() || !id || id.length>128 ||
       typeof rid!=="string" || !/^[A-Za-z0-9_-]{1,128}$/.test(rid) ||
       ![1,-1].includes(delta) || !Number.isSafeInteger(expected) || expected<0 ||
       !reason || reason.length>200)
      return fail("端末・残高・補正理由を確認してください。",400,"ADM-PT-01",true);
    const attempt=crypto.randomUUID();
    // CAS + 一意の操作番号。台帳・残高変更を同じD1 batchにする。
    const result=await db.batch([
      db.prepare(`INSERT INTO admin_point_adjustments_v1(request_id,device_id,delta,reason,attempt_id,points_before,points_after)
        SELECT ?,?,?,?,?,p.current_points,p.current_points+? FROM stamp_points p JOIN devices d ON d.device_id=p.device_id
        WHERE p.device_id=? AND typeof(p.current_points)='integer' AND p.current_points=?
        AND p.current_points+?>=0 AND (?=-1 OR p.current_points+?<=20)
        ON CONFLICT(request_id) DO NOTHING`).bind(rid,id,delta,reason,attempt,delta,id,expected,delta,delta,delta),
      db.prepare(`UPDATE stamp_points SET current_points=current_points+? WHERE device_id=?
        AND EXISTS(SELECT 1 FROM admin_point_adjustments_v1 WHERE request_id=? AND attempt_id=?)`).bind(delta,id,rid,attempt),
      db.prepare("SELECT device_id,delta,reason,attempt_id,points_before,points_after FROM admin_point_adjustments_v1 WHERE request_id=?").bind(rid),
      db.prepare("SELECT current_points FROM stamp_points WHERE device_id=?").bind(id)
    ]);
    const record=result[2].results[0];
    if(!record || record.device_id!==id || record.delta!==delta || record.reason!==reason || record.points_before!==expected)
      return fail("補正できません。最新残高・上限・操作番号を確認してください。",409,"ADM-PT-02",true);
    return reply({ok:true,replayed:record.attempt_id!==attempt,points_before:record.points_before,
      points_after:record.points_after,current_points:result[3].results[0]?.current_points??null});
  }

  src_default.fetch=async function(request,env,ctx) {
    const path=new URL(request.url).pathname;
    if(!paths.has(path)) return previousFetch.call(this,request,env,ctx);
    if(request.method==="OPTIONS") return new Response(null,{status:204,headers});
    if(typeof env.ADMIN_PASSWORD!=="string" || !env.ADMIN_PASSWORD.trim())
      return fail("管理認証が設定されていません。",503,"ADM-PT-03");
    if(request.headers.get("Authorization")!==`Bearer ${env.ADMIN_PASSWORD}`)
      return fail("管理認証に失敗しました。",401,"ADM-PT-03");
    const now=Date.now();
    try {
      if(path==="/admin/points-today" && request.method==="GET") return await today(env.DB,now);
      if(path==="/admin/points-adjust" && request.method==="POST") return await adjust(env.DB,request);
      return fail("操作方法が不正です。",405,"ADM-PT-01",true);
    } catch {
      return fail("ポイント管理の結果を確認できません。DB設定・通信を確認してください。",503,"ADM-PT-04");
    }
  };
}

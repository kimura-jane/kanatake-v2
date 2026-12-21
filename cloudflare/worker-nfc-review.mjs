// REVIEW CANDIDATE: based on worker-1.4.0.js and pasted production Worker.
// Production only: leave NFC_CHECKIN_ENABLED and NFC_CHECKIN_START_JST unset until authorized.
// Arbitrary nonempty QR is intentionally supported per operator requirement.

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const receivedAt = Date.now();

    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Cache-Control": "no-store",
      "Content-Type": "application/json"
    };

    if (method === "OPTIONS") {
      return new Response(null, { headers });
    }

    try {
      // === デバイス登録 ===
      if (path === "/devices" && method === "POST") {
        const { device_id } = await readBody(request);
        if (!device_id) return json({ error: "device_id required" }, 400, headers);
        await env.DB.prepare(
          "INSERT OR IGNORE INTO devices (device_id) VALUES (?)"
        ).bind(device_id).run();
        return json({ ok: true }, 200, headers);
      }

      // === 初回クーポン使用 ===
      if (path === "/welcome-coupon" && method === "POST") {
        const { device_id, choice } = await readBody(request);
        if (!device_id || !choice) return json({ error: "device_id and choice required" }, 400, headers);
        const device = await env.DB.prepare(
          "SELECT welcome_coupon_used FROM devices WHERE device_id = ?"
        ).bind(device_id).first();
        if (!device) return json({ error: "device not found" }, 404, headers);
        const claimed = await env.DB.prepare(
          "UPDATE devices SET welcome_coupon_used = 1 WHERE device_id = ? AND COALESCE(welcome_coupon_used, 0) = 0 RETURNING device_id"
        ).bind(device_id).first();
        if (!claimed) return json({ error: "already used" }, 409, headers);
        return json({ ok: true, choice }, 200, headers);
      }

      // === 初回クーポン状態確認 ===
      if (path === "/welcome-coupon/status" && method === "POST") {
        const { device_id } = await readBody(request);
        if (!device_id) return json({ error: "device_id required" }, 400, headers);
        const device = await env.DB.prepare(
          "SELECT welcome_coupon_used FROM devices WHERE device_id = ?"
        ).bind(device_id).first();
        if (!device) return json({ used: false }, 200, headers);
        return json({ used: !!device.welcome_coupon_used }, 200, headers);
      }

      // ★★ 追加: 誕生月取得 (GET /birthday) ★★
      if (path === "/birthday" && method === "GET") {
        const device_id = url.searchParams.get("device_id");
        if (!device_id) return json({ error: "device_id required" }, 400, headers);
        const device = await env.DB.prepare(
          "SELECT birth_month FROM devices WHERE device_id = ?"
        ).bind(device_id).first();
        if (!device) return json({ ok: true, birth_month: null }, 200, headers);
        return json({ ok: true, birth_month: toBirthMonth(device.birth_month) }, 200, headers);
      }

      // === 誕生月登録 ===
      if (path === "/birthday" && method === "POST") {
        const { device_id, birth_month } = await readBody(request);
        if (!device_id || birth_month == null) return json({ error: "device_id and birth_month required" }, 400, headers);
        // 旧アプリは "11" のような文字列を送る場合がある。整数1〜12以外（"5abc"・true等）は保存しない。
        const month = typeof birth_month === "number" ? birth_month
          : typeof birth_month === "string" && /^\d{1,2}$/.test(birth_month.trim()) ? Number(birth_month.trim())
          : NaN;
        if (!Number.isInteger(month) || month < 1 || month > 12) return json({ error: "invalid month" }, 400, headers);
        // 既に登録済みか確認 → 変更不可
        const device = await env.DB.prepare(
          "SELECT birth_month FROM devices WHERE device_id = ?"
        ).bind(device_id).first();
        if (!device) return json({ error: "device not found" }, 404, headers);
        if (toBirthMonth(device.birth_month) !== null) {
          return json({ error: "birth_month already set" }, 403, headers);
        }
        await env.DB.prepare(
          "UPDATE devices SET birth_month = ? WHERE device_id = ?"
        ).bind(month, device_id).run();
        return json({ ok: true, birth_month: month }, 200, headers);
      }

      // === 誕生日クーポン状態確認 ===
      if (path === "/birthday-coupon/status" && method === "POST") {
        const { device_id } = await readBody(request);
        if (!device_id) return json({ error: "device_id required" }, 400, headers);
        const device = await env.DB.prepare(
          "SELECT birth_month, birthday_coupon_used_year FROM devices WHERE device_id = ?"
        ).bind(device_id).first();
        if (!device || !device.birth_month) return json({ registered: false }, 200, headers);
        const [currentYear,currentMonth] = getJstDate(new Date(receivedAt)).split("-").map(Number);
        const isBirthMonth = toBirthMonth(device.birth_month) === currentMonth;
        const alreadyUsed = device.birthday_coupon_used_year === currentYear;
        return json({
          registered: true,
          birth_month: device.birth_month,
          is_birth_month: isBirthMonth,
          available: isBirthMonth && !alreadyUsed,
          used_this_year: alreadyUsed
        }, 200, headers);
      }

      // === 誕生日クーポン使用 ===
      if (path === "/birthday-coupon" && method === "POST") {
        const { device_id, choice } = await readBody(request);
        if (!device_id || !choice) return json({ error: "device_id and choice required" }, 400, headers);
        const device = await env.DB.prepare(
          "SELECT birth_month, birthday_coupon_used_year FROM devices WHERE device_id = ?"
        ).bind(device_id).first();
        if (!device || !device.birth_month) return json({ error: "birth_month not set" }, 400, headers);
        const [currentYear,currentMonth] = getJstDate(new Date(receivedAt)).split("-").map(Number);
        if (toBirthMonth(device.birth_month) !== currentMonth) return json({ error: "not your birth month" }, 403, headers);
        const claimed = await env.DB.prepare(
          "UPDATE devices SET birthday_coupon_used_year = ? WHERE device_id = ? AND birth_month = ? AND birthday_coupon_used_year IS NOT ? RETURNING device_id"
        ).bind(currentYear, device_id, currentMonth, currentYear).first();
        if (!claimed) return json({ error: "already used this year" }, 409, headers);
        return json({ ok: true, choice }, 200, headers);
      }

      // === FiNANCiEクーポンコード入力 ===
      if (path === "/redeem-code" && method === "POST") {
        const { device_id, code } = await readBody(request);
        if (!device_id || !code) return json({ error: "device_id and code required" }, 400, headers);
        const coupon = await env.DB.prepare("SELECT * FROM coupon_codes WHERE code = ?").bind(code).first();
        if (!coupon) return json({ error: "invalid code" }, 404, headers);
        // 新規取得の証明を同一batch内で共有する。単に「使用済みかつ同端末」では、
        // 過去の取得済みコードに対する再送で user_coupons を再作成してしまう。
        // used_at に一時的な乱数マーカーを入れ、同一トランザクション内で必ずNULLへ戻す。
        // D1 batchは全SQLを1トランザクションとして実行するため、中間値は外部に公開されない。
        const claimMarker = `pending-${crypto.randomUUID()}`;
        const outcomes = await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO user_coupons (device_id, code, name, image, prize, used_at) " +
            "SELECT ?, c.code, c.name, c.image, c.prize, ? FROM coupon_codes c " +
            "WHERE c.code = ? AND c.used = 0 " +
            "AND NOT EXISTS (SELECT 1 FROM user_coupons u WHERE u.code = c.code) " +
            "RETURNING id"
          ).bind(device_id, claimMarker, code),
          env.DB.prepare(
            "UPDATE coupon_codes SET used = 1, used_by_device = ?, " +
            "used_at = datetime('now'), redeemed_at = datetime('now') " +
            "WHERE code = ? AND used = 0 AND EXISTS (" +
            "SELECT 1 FROM user_coupons WHERE device_id = ? AND code = ? AND used_at = ?) RETURNING code"
          ).bind(device_id, code, device_id, code, claimMarker),
          env.DB.prepare(
            "UPDATE user_coupons SET used_at = NULL WHERE device_id = ? AND code = ? " +
            "AND used_at = ? AND EXISTS (SELECT 1 FROM coupon_codes " +
            "WHERE code = ? AND used = 1 AND used_by_device = ?) RETURNING id"
          ).bind(device_id, code, claimMarker, code, device_id)
        ]);
        const counts = outcomes.map(x => x.results?.length ?? 0);
        if (counts.every(n => n === 0)) return json({ error: "already used" }, 409, headers);
        if (!counts.every(n => n === 1)) {
          // この状態は正常なスキーマ下では起こらない。成功を偽装せず監視対象の500にする。
          return json({ error: "coupon claim inconsistent" }, 500, headers);
        }
        return json({ ok: true, prize: coupon.prize, name: coupon.name }, 200, headers);
      }

      if (path === "/my-coupons" && method === "GET") {
        const deviceId = url.searchParams.get("device_id");
        if (!deviceId) return json({ error: "device_id required" }, 400, headers);
        const coupons = await env.DB.prepare("SELECT id, code, name, image, prize, acquired_at, used, used_at FROM user_coupons WHERE device_id = ? ORDER BY acquired_at DESC, id DESC").bind(deviceId).all();
        return json({ coupons: coupons.results }, 200, headers);
      }
      if (path === "/use-coupon" && method === "POST") {
        const { device_id, code, coupon_id } = await readBody(request);
        if (!device_id || !code || (coupon_id != null && (!Number.isSafeInteger(coupon_id) || coupon_id < 1))) return json({ error: "invalid coupon payload" }, 400, headers);
        const result = await env.DB.prepare("UPDATE user_coupons SET used = 1, used_at = datetime('now') WHERE id = (SELECT id FROM user_coupons WHERE device_id = ? AND code = ? AND (? IS NULL OR id = ?) ORDER BY id LIMIT 1) AND COALESCE(used, 0) = 0 RETURNING id").bind(device_id, code, coupon_id ?? null, coupon_id ?? null).first();
        return result ? json({ ok: true }, 200, headers) : json({ error: "coupon not found or already used" }, 409, headers);
      }

      if (path === "/checkin-policy" && method === "POST") {
        const b = await readBody(request);
        const id = validId(b.device_id);
        if (!id) return json({error:"device_id required"},400,headers);
        const exception = await qrAllowed(env.DB,id);
        return json({ok:true,qr_allowed:receivedAt < QR_CUTOFF || exception,qr_exception:exception,
          nfc_enabled:openNfcStart(env,receivedAt)!==null,qr_cutoff_jst:QR_CUTOFF_JST,server_time:new Date(receivedAt).toISOString()},200,headers);
      }
      if (path === "/checkin-v2" && method === "POST") {
        const result = await secureCheckin(env, await readBody(request), receivedAt);
        return json(result.body,result.status,headers);
      }
      // Untrusted coordinates never constitute visit proof.
      if (path === "/checkin" && method === "POST") {
        return json({error:"アプリを最新版に更新してください。",code:"app_update_required",retryable:false},426,headers);
      }

      // === チェックイン履歴取得 ===
      if (path === "/checkin-history" && (method === "POST" || method === "GET")) {
        const { device_id } = method === "GET" ? { device_id: url.searchParams.get("device_id") } : await readBody(request);
        if (!device_id) return json({ error: "device_id required" }, 400, headers);
        const logs = await env.DB.prepare(
          "SELECT spot_name, checked_in_at FROM checkin_logs WHERE device_id = ? ORDER BY checked_in_at DESC LIMIT 50"
        ).bind(device_id).all();
        return json({ history: logs.results }, 200, headers);
      }

      // === ポイント取得 ===
      if (path === "/points" && method === "POST") {
        const { device_id } = await readBody(request);
        if (!device_id) return json({ error: "device_id required" }, 400, headers);
        const points = await env.DB.prepare(
          "SELECT current_points, total_redeemed, megami_coupon_active FROM stamp_points WHERE device_id = ?"
        ).bind(device_id).first();
        if (!points) return json({ current_points: 0, total_redeemed: 0, megami_coupon_active: 0 }, 200, headers);
        return json(points, 200, headers);
      }

      // === ポイント特典交換（女神のほほえみクーポン受け取り） ===
      if (path === "/redeem-points" && method === "POST") {
        const body = await readBody(request);
        // 旧アプリは required_points を送らない。未指定は20として扱い、明示された別値だけ拒否する。
        const requiredPoints = body.required_points == null ? 20 : Number(body.required_points);
        if (requiredPoints !== 20) return json({ error: "required_points must be 20" }, 400, headers);
        const result = await applyCouponOperation(env.DB, "redeem", body);
        return json(result.body, result.status, headers);
      }

      // === 女神のほほえみクーポン使用 ===
      if (path === "/megami-coupon/use" && method === "POST") {
        const result = await applyCouponOperation(env.DB, "use", await readBody(request));
        return json(result.body, result.status, headers);
      }

      // === 口コミ一覧（承認済み） ===
      if (path === "/reviews" && method === "GET") {
        const reviews = await env.DB.prepare(
          "SELECT id, nickname, body, owner_reply, owner_reply_at, created_at FROM reviews WHERE approved = 1 ORDER BY created_at DESC LIMIT 50"
        ).all();
        return json({ reviews: reviews.results }, 200, headers);
      }

      // === 口コミ投稿 ===
      if (path === "/reviews" && method === "POST") {
        const { device_id, nickname, body } = await readBody(request);
        if (!device_id || !nickname || !body) return json({ error: "device_id, nickname, body required" }, 400, headers);
        if (nickname.length > 50) return json({ error: "nickname max 50 chars" }, 400, headers);

        const today = getJstDate(new Date(receivedAt));
        const already = await env.DB.prepare(
          "SELECT id FROM reviews WHERE device_id = ? AND date(created_at, '+9 hours') = ?"
        ).bind(device_id, today).first();
        if (already) return json({ error: "one review per day" }, 429, headers);

        await env.DB.prepare(
          "INSERT INTO reviews (device_id, nickname, body) VALUES (?, ?, ?)"
        ).bind(device_id, nickname, body).run();
        return json({ ok: true }, 200, headers);
      }

      // === お知らせ取得 ===
      if (path === "/notices" && method === "GET") {
        const all = url.searchParams.get("all");
        const limit = all === "1" ? 50 : 3;
        const notices = await env.DB.prepare(
          "SELECT id, body, created_at FROM notices ORDER BY created_at DESC LIMIT ?"
        ).bind(limit).all();
        return json({ notices: notices.results }, 200, headers);
      }

      // ========== 管理画面API ==========

      // === 管理認証チェック ===
      if (path.startsWith("/admin/")) {
        // Secret未設定時に「Bearer undefined」等で管理者認証が成立するのを防止。
        if (typeof env.ADMIN_PASSWORD !== "string" || !env.ADMIN_PASSWORD.trim()) {
          return json({ error: "admin not configured" }, 503, headers);
        }
        const auth = request.headers.get("Authorization");
        if (!auth || auth !== `Bearer ${env.ADMIN_PASSWORD}`) {
          return json({ error: "unauthorized" }, 401, headers);
        }
      }

      // New management routes are reached only after existing bearer authentication.
      const checkinAdmin = await handleCheckinAdmin(env.DB,path,method,request);
      if (checkinAdmin) return json(checkinAdmin.body,checkinAdmin.status,headers);

      // === 口コミ一覧（管理用・全件） ===
      if (path === "/admin/reviews" && method === "GET") {
        const reviews = await env.DB.prepare(
          "SELECT * FROM reviews ORDER BY created_at DESC LIMIT 100"
        ).all();
        return json({ reviews: reviews.results }, 200, headers);
      }

      // === 口コミ承認 ===
      if (path.match(/^\/admin\/reviews\/(\d+)\/approve$/) && method === "POST") {
        const id = path.match(/^\/admin\/reviews\/(\d+)\/approve$/)[1];
        await env.DB.prepare(
          "UPDATE reviews SET approved = 1 WHERE id = ?"
        ).bind(id).run();
        return json({ ok: true }, 200, headers);
      }

      // === 口コミ返信 ===
      if (path.match(/^\/admin\/reviews\/(\d+)\/reply$/) && method === "POST") {
        const id = path.match(/^\/admin\/reviews\/(\d+)\/reply$/)[1];
        const { reply } = await readBody(request);
        if (!reply) return json({ error: "reply required" }, 400, headers);
        await env.DB.prepare(
          "UPDATE reviews SET owner_reply = ?, owner_reply_at = datetime('now') WHERE id = ?"
        ).bind(reply, id).run();
        return json({ ok: true }, 200, headers);
      }

      // === 口コミ削除 ===
      if (path.match(/^\/admin\/reviews\/(\d+)$/) && method === "DELETE") {
        const id = path.match(/^\/admin\/reviews\/(\d+)$/)[1];
        await env.DB.prepare(
          "DELETE FROM reviews WHERE id = ?"
        ).bind(id).run();
        return json({ ok: true }, 200, headers);
      }

      // === クーポン発行 ===
      if (path === "/admin/coupons" && method === "POST") {
        const { prize } = await readBody(request);
        if (!prize) return json({ error: "prize required" }, 400, headers);
        const code = "KNT-" + Math.random().toString(36).substring(2, 8).toUpperCase();
        await env.DB.prepare(
          "INSERT INTO coupon_codes (code, prize) VALUES (?, ?)"
        ).bind(code, prize).run();
        return json({ ok: true, code }, 200, headers);
      }

      // === クーポン一覧 ===
      if (path === "/admin/coupons" && method === "GET") {
        const coupons = await env.DB.prepare(
          "SELECT * FROM coupon_codes ORDER BY created_at DESC"
        ).all();
        return json({ coupons: coupons.results }, 200, headers);
      }

      // === お知らせ投稿 ===
      if (path === "/admin/notices" && method === "POST") {
        const { body } = await readBody(request);
        if (!body) return json({ error: "body required" }, 400, headers);
        await env.DB.prepare(
          "INSERT INTO notices (body) VALUES (?)"
        ).bind(body).run();
        return json({ ok: true }, 200, headers);
      }

      // === お知らせ削除 ===
      if (path.match(/^\/admin\/notices\/(\d+)$/) && method === "DELETE") {
        const id = path.match(/^\/admin\/notices\/(\d+)$/)[1];
        await env.DB.prepare(
          "DELETE FROM notices WHERE id = ?"
        ).bind(id).run();
        return json({ ok: true }, 200, headers);
      }

      // === 出店場所登録 ===
      if (path === "/admin/locations" && method === "POST") {
        const { name, latitude, longitude } = await readBody(request);
        if (!name || latitude == null || longitude == null) return json({ error: "name, latitude, longitude required" }, 400, headers);
        await env.DB.prepare(
          "INSERT INTO locations (name, latitude, longitude) VALUES (?, ?, ?)"
        ).bind(name, latitude, longitude).run();
        return json({ ok: true }, 200, headers);
      }

      // === 出店場所一覧 ===
      if (path === "/admin/locations" && method === "GET") {
        const locations = await env.DB.prepare(
          "SELECT * FROM locations ORDER BY id"
        ).all();
        return json({ locations: locations.results }, 200, headers);
      }

      // === 端末情報検索（管理用） ===
      if (path === "/admin/device-info" && method === "POST") {
        const { device_id } = await readBody(request);
        if (!device_id) return json({ error: "device_id required" }, 400, headers);

        const device = await env.DB.prepare(
          "SELECT device_id, welcome_coupon_used, birth_month, birthday_coupon_used_year FROM devices WHERE device_id = ?"
        ).bind(device_id).first();
        if (!device) return json({ error: "device not found" }, 404, headers);

        const points = await env.DB.prepare(
          "SELECT current_points, total_redeemed, megami_coupon_active FROM stamp_points WHERE device_id = ?"
        ).bind(device_id).first();

        const checkins = await env.DB.prepare(
          "SELECT COUNT(*) as count FROM checkin_logs WHERE device_id = ?"
        ).bind(device_id).first();

        const couponOperations = await env.DB.prepare(
          "SELECT operation, request_id, coupon_generation, created_at FROM coupon_operations_v1 WHERE device_id = ? ORDER BY id DESC LIMIT 10"
        ).bind(device_id).all();

        return json({
          device_id: device.device_id,
          welcome_coupon_used: !!device.welcome_coupon_used,
          birth_month: device.birth_month,
          birthday_coupon_used_year: device.birthday_coupon_used_year,
          current_points: points ? points.current_points : 0,
          total_redeemed: points ? points.total_redeemed : 0,
          megami_coupon_active: points ? points.megami_coupon_active : 0,
          checkin_count: checkins ? checkins.count : 0,
          qr_allowed: await qrAllowed(env.DB,device_id),
          coupon_operations: (couponOperations.results || []).map((row) => ({
            ...row, legacy: String(row.request_id).startsWith("legacy-")
          }))
        }, 200, headers);
      }

      // === ポイント手動付与（管理用） ===
      if (path === "/admin/add-points" && method === "POST") {
        const { device_id, points } = await readBody(request);
        if (!device_id || !points || points < 1) return json({ error: "device_id and points (>=1) required" }, 400, headers);

        const device = await env.DB.prepare(
          "SELECT device_id FROM devices WHERE device_id = ?"
        ).bind(device_id).first();
        if (!device) return json({ error: "device not found" }, 404, headers);

        if (!Number.isSafeInteger(points) || points < 1 || points > 20) return json({ error: "invalid points" }, 400, headers);
        const added = await env.DB.prepare(
          "INSERT INTO stamp_points (device_id, current_points, megami_coupon_active) VALUES (?, ?, 0) ON CONFLICT(device_id) DO UPDATE SET current_points = stamp_points.current_points + excluded.current_points WHERE stamp_points.current_points + excluded.current_points <= 20 RETURNING current_points"
        ).bind(device_id, points).first();
        if (!added) return json({ error: "points would exceed 20" }, 400, headers);

        const updated = await env.DB.prepare(
          "SELECT current_points FROM stamp_points WHERE device_id = ?"
        ).bind(device_id).first();

        return json({ ok: true, current_points: updated.current_points }, 200, headers);
      }

      return json({ error: "not found" }, 404, headers);

    } catch (err) {
      return json({ error: err instanceof InvalidPayload ? "invalid request body" : "internal server error" }, err instanceof InvalidPayload ? 400 : 500, headers);
    }
  }
};


const QR_CUTOFF_JST = "2027-03-01T00:00:00+09:00";
const QR_CUTOFF = Date.parse(QR_CUTOFF_JST);
// This floor is NOT a scheduled opening. Both operator-controlled settings are required.
// The authoritative clock is server receipt time, independent of the QR transition.
const NFC_EARLIEST = Date.parse("2026-12-27T11:00:00+09:00");
function openNfcStart(env,receivedAt) {
  const value=env.NFC_CHECKIN_START_JST;
  if(env.NFC_CHECKIN_ENABLED!=="1" || typeof value!=="string" ||
     !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/.test(value)) return null;
  const start=Date.parse(value);
  if(!(start>=NFC_EARLIEST && receivedAt>=start)) return null;
  // Reject dates normalized by Date.parse (e.g. a nonexistent Feb 29 or hour 24).
  const jst=new Date(start+9*3600000).toISOString().slice(0,19);
  return jst===value.slice(0,19) ? start : null;
}
const AUTO_AGE_MS = 48 * 3600000;
const FEED_URL = "https://kimura-jane.github.io/kanatae-app/spots-feed.json";
function validId(v) { return typeof v === "string" && v.trim() && v.trim().length <= 128 ? v.trim() : ""; }
function result(status,code,error,extra={}) { return {status,body:{ok:false,code,error,...extra}}; }
function validUid(v) {
  return typeof v==="string" && /^[0-9a-f]{14}$/i.test(v) ? v.toLowerCase() : "";
}
function validToken(v) { return typeof v==="string" && /^[0-9a-f]{64}$/.test(v); }
function validCounter(v) { return typeof v==="string" && /^[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : ""; }
async function tokenHash(token) {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}
function newTagToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
}
async function nfcTagActive(db,uid,hash) {
  return !!(await db.prepare("SELECT 1 AS allowed FROM nfc_tags t JOIN nfc_tag_credentials c ON c.uid=t.uid WHERE t.uid=? AND t.enabled=1 AND c.token_hash=?").bind(uid,hash).first());
}
async function qrAllowed(db,id) {
  return !!(await db.prepare("SELECT 1 AS allowed FROM qr_allowed_devices WHERE device_id=? AND enabled=1").bind(id).first());
}
async function scheduleState(day) {
  try {
    const response=await fetch(FEED_URL,{signal:AbortSignal.timeout(5000),redirect:"error"});
    if(!response.ok) return "unavailable";
    const feed=await response.json();
    if(!Array.isArray(feed) || !feed.length || !feed.every(x=>x && typeof x.date==="string" && /^\d{4}-\d{2}-\d{2}$/.test(x.date))) return "unavailable";
    return feed.some(x=>x.date===day)?"open":"not_listed";
  } catch { return "unavailable"; }
}
function reviewReply(v,code="checkin_pending_review") {
  // Old clients retain a rejected record and continue the rest of the queue.
  // Updated clients may request a distinct 202 state and poll with the same request_id.
  return result(v.reviewProtocol===2?202:403,code,"店舗で来店記録を確認中です。ポイントはまだ付与されていません。",{retryable:false});
}
async function findClaim(db,v) {
  const row=await db.prepare("SELECT device_id,checkin_date_jst FROM checkin_claims_v2 WHERE request_id=?").bind(v.requestId).first();
  if(!row) return null;
  if(row.device_id!==v.deviceId || row.checkin_date_jst!==v.dayJst) return result(400,"request_id_reused","受付IDが重複しています。");
  const p=await db.prepare("SELECT current_points FROM stamp_points WHERE device_id=?").bind(v.deviceId).first();
  return {status:200,body:{ok:true,location:v.spotName||"出店場所",current_points:p?.current_points??0}};
}
async function auditCheckin(db,v,outcome,reason="") {
  // Do not store raw QR or tokens. Best-effort audit does not undo a committed point.
  try { await db.prepare("INSERT INTO checkin_audit_logs(device_id,request_id,method,result,reason) VALUES(?,?,?,?,?)")
    .bind(v.deviceId,v.requestId,v.method||"qr",outcome,reason).run(); } catch {}
}
async function queueReview(db,v,reason) {
  const replay=await findClaim(db,v); if(replay) return replay;
  // One review per device/day and at most seven new reviews per rolling seven days.
  // D1 executes this single write atomically; a new request_id cannot bypass the limits.
  await db.prepare("INSERT INTO checkin_pending_reviews(request_id,device_id,scanned_at,scanned_date_jst,spot_name,reason,created_at) SELECT ?,?,?,?,?,?,datetime(?) WHERE NOT EXISTS (SELECT 1 FROM checkin_claims_v2 WHERE device_id=? AND checkin_date_jst=?) AND NOT EXISTS (SELECT 1 FROM checkin_pending_reviews WHERE device_id=? AND scanned_date_jst=?) AND (SELECT count(*) FROM checkin_pending_reviews WHERE device_id=? AND created_at>=datetime(?,'-7 days'))<7 ON CONFLICT DO NOTHING")
    .bind(v.requestId,v.deviceId,v.scannedAt,v.dayJst,v.spotName,reason,new Date(v.receivedAt).toISOString(),v.deviceId,v.dayJst,v.deviceId,v.dayJst,v.deviceId,new Date(v.receivedAt).toISOString()).run();
  const claim=await findClaim(db,v); if(claim) return claim;
  const row=await db.prepare("SELECT device_id,scanned_date_jst,status FROM checkin_pending_reviews WHERE request_id=?").bind(v.requestId).first();
  if(row) {
    if(row.device_id!==v.deviceId||row.scanned_date_jst!==v.dayJst) return result(400,"request_id_reused","受付IDが重複しています。");
    if(row.status==="rejected") return result(403,"checkin_review_rejected","店舗確認の結果、付与対象外となりました。",{retryable:false});
    if(row.status==="approved") return result(409,"checkin_review_already_resolved","確認済みです。残高をご確認ください。");
    await auditCheckin(db,v,"pending",reason);
    return reviewReply(v);
  }
  const same=await db.prepare("SELECT status FROM checkin_pending_reviews WHERE device_id=? AND scanned_date_jst=?").bind(v.deviceId,v.dayJst).first();
  if(same) return result(409,"checkin_review_exists","同じ日の来店記録は確認済みまたは確認中です。",{retryable:false});
  const claimed=await db.prepare("SELECT 1 AS present FROM checkin_claims_v2 WHERE device_id=? AND checkin_date_jst=?").bind(v.deviceId,v.dayJst).first();
  if(claimed) return {status:409,body:{error:"already checked in today"}};
  return result(403,"checkin_review_limit","確認受付の上限に達しました。店舗にご相談ください。",{retryable:false});
}
async function secureCheckin(env,b,receivedAt) {
  const db=env.DB, deviceId=validId(b.device_id), requestId=validId(b.request_id);
  const qr=typeof b.qr_data==="string"?b.qr_data:"", time=typeof b.scanned_at==="string"?b.scanned_at:"";
  const dayJst=typeof b.scanned_date_jst==="string"?b.scanned_date_jst:"", at=new Date(time);
  const method=b.checkin_method===undefined?"qr":b.checkin_method;
  if(!["qr","nfc"].includes(method)) return result(400,"unsupported_checkin_method","この受付方法はまだ利用できません。");
  if(!deviceId||!requestId||(method==="qr"&&(!qr.trim()||qr.length>4096))||!ISO_INSTANT_RE.test(time)||!Number.isFinite(at.getTime())||getJstDate(at)!==dayJst)
    return result(400,"invalid_checkin_payload","来店記録の内容が不正です。");
  const v={deviceId,requestId,dayJst,scannedAt:at.toISOString(),receivedAt,spotName:typeof b.spot_name==="string"?b.spot_name.slice(0,200):"",method,reviewProtocol:b.review_protocol};
  const replay=await findClaim(db,v); if(replay) return replay;
  const pending=await db.prepare("SELECT device_id,scanned_date_jst,status FROM checkin_pending_reviews WHERE request_id=?").bind(requestId).first();
  if(pending) {
    if(pending.device_id!==deviceId||pending.scanned_date_jst!==dayJst) return result(400,"request_id_reused","受付IDが重複しています。");
    if(pending.status==="pending") return reviewReply(v);
    return result(403,"checkin_review_closed","この来店記録は確認済みです。残高をご確認ください。",{retryable:false});
  }
  const age=receivedAt-at.getTime();
  if(age>CHECKIN_TIME_POLICY.maxAgeMs) return result(403,"checkin_expired","来店受付から90日を過ぎました。店舗にご確認ください。",{retryable:false});
  if(age < -CHECKIN_TIME_POLICY.maxFutureMs || dayJst > getJstDate(new Date(receivedAt))) return result(400,"checkin_future","端末の日時をご確認ください。",{retryable:false});
  let nfc=null;
  if(method==="nfc") {
    // Replays above only read existing results. No new grant, review or counter while off.
    const start=openNfcStart(env,receivedAt);
    if(start===null) return result(503,"nfc_not_enabled","NFC受付は現在停止中です。",{retryable:true});
    if(at.getTime()<start) return result(403,"nfc_before_start","受付開始前の記録です。もう一度タグを読み取ってください。",{retryable:false});
    const uid=validUid(b.nfc_uid),counter=validCounter(b.nfc_counter);
    // Source is a client assertion, NOT cryptographic proof of a physical scan.
    if(!uid||!counter||!validToken(b.nfc_token)||!["ios_background","ios_reader","android_webnfc"].includes(b.nfc_source))
      return result(400,"invalid_nfc_read","NFCタグを読み取ってください。",{retryable:false});
    const hash=await tokenHash(b.nfc_token);
    if(!await nfcTagActive(db,uid,hash)) return result(403,"nfc_tag_not_allowed","このNFCタグは利用できません。",{retryable:false});
    nfc={uid,counter,hash};
    const used=await db.prepare("SELECT device_id,request_id FROM nfc_tag_reads WHERE uid=? AND counter=?").bind(uid,counter).first();
    if(used && used.device_id!==deviceId) return queueReview(db,v,"nfc_counter_reused");
    if(used) return result(409,"nfc_read_reused","もう一度NFCタグを読み取ってください。",{retryable:false});
  }
  // Intentionally accept any nonempty QR. This does not prove a store visit.
  const requireQrPermission=method==="qr" && receivedAt>=QR_CUTOFF;
  const exception=requireQrPermission && await qrAllowed(db,deviceId);
  if(requireQrPermission && !exception) {
    if(at.getTime()<QR_CUTOFF) return queueReview(db,v,"pre_cutoff_offline");
    return result(403,"qr_not_allowed","NFCで来店受付してください。アプリを最新版に更新してください。",{retryable:false});
  }
  if(age>AUTO_AGE_MS) return queueReview(db,v,"older_than_48h");
  const schedule=await scheduleState(dayJst);
  if(schedule!=="open") return queueReview(db,v,schedule==="not_listed"?"not_scheduled":"schedule_unavailable");
  const guard={sql:"NOT EXISTS (SELECT 1 FROM checkin_pending_reviews WHERE device_id=? AND scanned_date_jst=?)",args:[deviceId,dayJst]};
  const retroactive=dayJst<getJstDate(new Date(receivedAt));
  if(retroactive) {
    // At most one previous-day automatic award per device in a rolling 48 hours.
    const recentSql="SELECT 1 FROM checkin_claims_v2 WHERE device_id=? AND checkin_date_jst<date(created_at,'+9 hours') AND created_at>=datetime(?,'-48 hours')";
    const args=[deviceId,new Date(receivedAt).toISOString()];
    if(await db.prepare(recentSql+" LIMIT 1").bind(...args).first()) return queueReview(db,v,"retroactive_limit");
    guard.sql+=" AND NOT EXISTS ("+recentSql+")";guard.args.push(...args);
  }
  if(requireQrPermission) {guard.sql+=" AND EXISTS (SELECT 1 FROM qr_allowed_devices WHERE device_id=? AND enabled=1)";guard.args.push(deviceId);}
  if(nfc) {
    guard.sql+=" AND EXISTS (SELECT 1 FROM nfc_tags t JOIN nfc_tag_credentials c ON c.uid=t.uid WHERE t.uid=? AND t.enabled=1 AND c.token_hash=?) AND NOT EXISTS (SELECT 1 FROM nfc_tag_reads WHERE uid=? AND counter=?)";
    guard.args.push(nfc.uid,nfc.hash,nfc.uid,nfc.counter);
  }
  const outcome=await grantCheckinPoint(db,{...v,guard,nfc,auditReason:nfc?"nfc_registered_tag":requireQrPermission?"qr_exception":"qr_transition"});
  if(nfc && outcome.body.code==="checkin_permission_changed" && await nfcTagActive(db,nfc.uid,nfc.hash)) {
    const used=await db.prepare("SELECT device_id FROM nfc_tag_reads WHERE uid=? AND counter=?").bind(nfc.uid,nfc.counter).first();
    if(used && used.device_id!==deviceId) return queueReview(db,v,"nfc_counter_reused");
    if(used) return result(409,"nfc_read_reused","もう一度NFCタグを読み取ってください。",{retryable:false});
  }
  if(retroactive && outcome.body.code==="checkin_permission_changed" && (!nfc || await nfcTagActive(db,nfc.uid,nfc.hash)) && (!requireQrPermission || await qrAllowed(db,deviceId))) return queueReview(db,v,"retroactive_limit_or_review");
  if(outcome.status!==200) await auditCheckin(db,v,"not_granted",outcome.body.code||outcome.body.error||"");
  return outcome;
}
async function handleCheckinAdmin(db,path,method,request) {
  if(path==="/admin/nfc-tags" && method==="GET") {
    const rows=await db.prepare("SELECT t.uid,t.label,t.enabled,t.created_at,t.updated_at,CASE WHEN c.uid IS NULL THEN 0 ELSE 1 END AS provisioned,(SELECT max(r.created_at) FROM nfc_tag_reads r WHERE r.uid=t.uid) AS last_read_at FROM nfc_tags t LEFT JOIN nfc_tag_credentials c ON c.uid=t.uid ORDER BY t.enabled DESC,t.updated_at DESC,t.uid").all();
    return {status:200,body:{tags:rows.results}};
  }
  if(path==="/admin/nfc-tags" && method==="POST") {
    const b=await readBody(request),uid=validUid(b.uid);
    if(!uid || !["register","rotate","update"].includes(b.action) || (b.label!==undefined&&(typeof b.label!=="string"||b.label.length>100))) return result(400,"invalid_tag","UIDまたは設定が不正です。");
    if(b.action==="update") {
      if(![0,1].includes(b.enabled)) return result(400,"invalid_tag_state","有効・無効を指定してください。");
      const row=await db.prepare("UPDATE nfc_tags SET enabled=?,label=COALESCE(?,label),updated_at=datetime('now') WHERE uid=? AND (?=0 OR EXISTS (SELECT 1 FROM nfc_tag_credentials WHERE uid=?)) RETURNING uid").bind(b.enabled,b.label??null,uid,b.enabled,uid).first();
      return row?{status:200,body:{ok:true}}:result(404,"tag_not_provisioned","登録済みのタグを指定してください。");
    }
    const current=await db.prepare("SELECT t.uid,c.uid AS credential_uid FROM nfc_tags t LEFT JOIN nfc_tag_credentials c ON c.uid=t.uid WHERE t.uid=?").bind(uid).first();
    if(b.action==="register"&&current?.credential_uid) return result(409,"tag_exists","登録済みです。再発行を選んでください。");
    if(b.action==="rotate"&&!current?.credential_uid) return result(404,"tag_not_provisioned","登録済みのタグを指定してください。");
    const token=newTagToken(),hash=await tokenHash(token);
    const statements=[];
    if(b.action==="register") {
      statements.push(db.prepare("INSERT INTO nfc_tags(uid,label,enabled) VALUES(?,?,0) ON CONFLICT(uid) DO NOTHING").bind(uid,b.label??""));
      statements.push(db.prepare("INSERT INTO nfc_tag_credentials(uid,token_hash) VALUES(?,?) ON CONFLICT(uid) DO NOTHING RETURNING uid").bind(uid,hash));
    } else {
      statements.push(db.prepare("UPDATE nfc_tag_credentials SET token_hash=?,updated_at=datetime('now') WHERE uid=? RETURNING uid").bind(hash,uid));
    }
    statements.push(db.prepare("UPDATE nfc_tags SET enabled=0,label=COALESCE(?,label),updated_at=datetime('now') WHERE uid=? AND EXISTS (SELECT 1 FROM nfc_tag_credentials WHERE uid=? AND token_hash=?)").bind(b.label??null,uid,uid,hash));
    const outcomes=await db.batch(statements);
    if(!outcomes[b.action==="register"?1:0].results?.length) return result(409,"tag_changed","別の操作でタグが変更されました。");
    return {status:200,body:{ok:true,uid,token,enabled:0}};
  }
  if(path==="/admin/qr-allowed-devices" && method==="GET") {
    const rows=await db.prepare("SELECT q.device_id,q.enabled,q.note,q.created_at,q.updated_at,(SELECT max(l.checked_in_at) FROM checkin_logs l WHERE l.device_id=q.device_id) AS last_checkin_at FROM qr_allowed_devices q ORDER BY q.enabled DESC,q.updated_at DESC,q.device_id").all();
    return {status:200,body:{devices:rows.results}};
  }
  if(path==="/admin/qr-allowed-devices" && method==="POST") {
    const b=await readBody(request),id=validId(b.device_id);
    if(!id||![0,1].includes(b.enabled)||(b.note!==undefined&&(typeof b.note!=="string"||b.note.length>200))) return result(400,"invalid_permission","端末IDまたは設定が不正です。");
    const row=await db.prepare("INSERT INTO qr_allowed_devices(device_id,enabled,note) SELECT device_id,?,? FROM devices WHERE device_id=? ON CONFLICT(device_id) DO UPDATE SET enabled=excluded.enabled,note=CASE WHEN ?=1 THEN excluded.note ELSE qr_allowed_devices.note END,updated_at=datetime('now') RETURNING device_id").bind(b.enabled,b.note??"",id,b.note===undefined?0:1).first();
    return row?{status:200,body:{ok:true}}:result(404,"device_not_found","端末が登録されていません。");
  }
  if(path==="/admin/checkin-pending-reviews" && method==="GET") {
    const rows=await db.prepare("SELECT * FROM checkin_pending_reviews WHERE status='pending' ORDER BY created_at,request_id LIMIT 100").all();
    return {status:200,body:{reviews:rows.results}};
  }
  if(path==="/admin/checkin-pending-reviews/resolve" && method==="POST") {
    const b=await readBody(request),id=validId(b.request_id);
    if(!id||!["approve","reject"].includes(b.action)||(b.note!==undefined&&(typeof b.note!=="string"||b.note.length>200))) return result(400,"invalid_review","確認内容が不正です。");
    const row=await db.prepare("SELECT * FROM checkin_pending_reviews WHERE request_id=?").bind(id).first();
    if(!row) return result(404,"review_not_found","受付がありません。");
    if(row.status!=="pending") return result(409,"review_resolved","すでに確認済みです。");
    if(b.action==="reject") {
      const r=await db.prepare("UPDATE checkin_pending_reviews SET status='rejected',reviewed_at=datetime('now'),review_note=? WHERE request_id=? AND status='pending' RETURNING request_id").bind(b.note??"",id).first();
      return r?{status:200,body:{ok:true,status:"rejected"}}:result(409,"review_resolved","すでに確認済みです。");
    }
    const v={deviceId:row.device_id,requestId:id,dayJst:row.scanned_date_jst,scannedAt:row.scanned_at,spotName:row.spot_name,method:"review",
      guard:{sql:"EXISTS (SELECT 1 FROM checkin_pending_reviews WHERE request_id=? AND device_id=? AND scanned_date_jst=? AND status='pending')",args:[id,row.device_id,row.scanned_date_jst]},reviewNote:b.note??""};
    const outcome=await grantCheckinPoint(db,v);
    if(outcome.status===409) {
      // Only mark duplicate-day if the actual day is already granted.
      await db.prepare("UPDATE checkin_pending_reviews SET status='rejected',reviewed_at=datetime('now'),review_note='duplicate_day' WHERE request_id=? AND status='pending' AND (EXISTS (SELECT 1 FROM checkin_claims_v2 WHERE device_id=? AND checkin_date_jst=?) OR EXISTS (SELECT 1 FROM checkin_logs WHERE device_id=? AND date(checked_in_at,'+9 hours')=?))").bind(id,v.deviceId,v.dayJst,v.deviceId,v.dayJst).run();
    }
    if(outcome.status!==200) await auditCheckin(db,v,"not_granted","admin_review");
    return outcome;
  }
  return null;
}

const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// 数値・数値文字列のみを受け付ける（"3" は旧アプリのローカル保存形式として許容）
function toSafeInt(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d{1,15}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) ? n : null;
}

function toBirthMonth(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : null;
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), { status, headers });
}

function getDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}


function getJstDate(date) {
  return new Date(date.getTime() + 32400000).toISOString().slice(0, 10);
}

// DB.batch は原子的。今回発行した attemptId と一致する受付だけ加算・記録。
async function grantCheckinPoint(db, visit) {
  const { deviceId, requestId, dayJst, scannedAt } = visit;
  const spotName = visit.spotName || "出店場所";
  const previous = await db.prepare(
    "SELECT device_id, checkin_date_jst FROM checkin_claims_v2 WHERE request_id = ?"
  ).bind(requestId).first();
  if (previous) {
    if (previous.device_id !== deviceId || previous.checkin_date_jst !== dayJst) {
      return { status: 400, body: { error: "request_id reused" } };
    }
    const points = await db.prepare(
      "SELECT current_points FROM stamp_points WHERE device_id = ?"
    ).bind(deviceId).first();
    return { status: 200, body: { ok: true, location: spotName,
      current_points: points ? points.current_points : 0 } };
  }
  if (visit.policy) {
    const age = visit.receivedAt - new Date(scannedAt).getTime();
    const { maxAgeMs, maxFutureMs } = visit.policy;
    if (age > maxAgeMs) {
      // サーバーは受付を保存しない（残すのは端末側）。受付日時と案内を返して表示できるようにする。
      return { status: 403, body: { code: "checkin_expired", retryable: false,
        scanned_at: new Date(scannedAt).toISOString(), received_at: new Date(visit.receivedAt).toISOString(),
        error: "来店受付から90日を過ぎたため、ポイントは付与されませんでした。お手数ですが店舗へご確認ください。" } };
    }
    if (age < -maxFutureMs) {
      return { status: 400, body: { code: "checkin_future", retryable: false,
        scanned_at: new Date(scannedAt).toISOString(), received_at: new Date(visit.receivedAt).toISOString(),
        error: "端末の日時をご確認ください。" } };
    }
  }
  const attemptId = crypto.randomUUID();
  const guard=visit.guard||{sql:"1=1",args:[]};
  const statements=[
    db.prepare("INSERT OR IGNORE INTO devices (device_id) VALUES (?)").bind(deviceId),
    db.prepare(
      "INSERT INTO checkin_claims_v2 " +
      "(request_id, device_id, checkin_date_jst, attempt_id, created_at) " +
      "SELECT ?, ?, ?, ?, datetime(?) WHERE NOT EXISTS (" +
      "SELECT 1 FROM checkin_logs WHERE device_id = ? " +
      "AND date(checked_in_at, '+9 hours') = ?" +
      ") AND "+guard.sql+" ON CONFLICT DO NOTHING"
    ).bind(requestId, deviceId, dayJst, attemptId, new Date(visit.receivedAt??Date.now()).toISOString(),deviceId, dayJst,...guard.args),
    db.prepare(
      "UPDATE stamp_points SET current_points = COALESCE(current_points, 0) + 1 WHERE device_id = ? " +
      "AND EXISTS (SELECT 1 FROM checkin_claims_v2 WHERE request_id = ? AND attempt_id = ?)"
    ).bind(deviceId, requestId, attemptId),
    db.prepare(
      "INSERT INTO stamp_points (device_id, current_points, megami_coupon_active) " +
      "SELECT ?, 1, 0 WHERE NOT EXISTS (" +
      "SELECT 1 FROM stamp_points WHERE device_id = ?" +
      ") AND EXISTS (" +
      "SELECT 1 FROM checkin_claims_v2 WHERE request_id = ? AND attempt_id = ?)"
    ).bind(deviceId, deviceId, requestId, attemptId),
    db.prepare(
      "INSERT INTO checkin_logs (device_id, location_id, spot_name, checked_in_at) " +
      "SELECT ?, 0, ?, datetime(?) WHERE EXISTS (" +
      "SELECT 1 FROM checkin_claims_v2 WHERE request_id = ? AND attempt_id = ?)"
    ).bind(deviceId, spotName, scannedAt, requestId, attemptId)
  ];
  if(visit.nfc) statements.push(db.prepare("INSERT INTO nfc_tag_reads(uid,counter,device_id,request_id) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM checkin_claims_v2 WHERE request_id=? AND attempt_id=?)").bind(visit.nfc.uid,visit.nfc.counter,deviceId,requestId,requestId,attemptId));
  // Record each newly awarded point atomically, including exception QR and manual approval.
  statements.push(db.prepare("INSERT INTO checkin_audit_logs(device_id,request_id,method,result,reason) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM checkin_claims_v2 WHERE request_id=? AND attempt_id=?)").bind(deviceId,requestId,visit.method||"qr",visit.method==="review"?"approved":"accepted",visit.auditReason||(visit.method==="review"?"admin_review":""),requestId,attemptId));
  if(visit.method==="review") statements.push(db.prepare("UPDATE checkin_pending_reviews SET status='approved',reviewed_at=datetime('now'),review_note=? WHERE request_id=? AND status='pending' AND EXISTS (SELECT 1 FROM checkin_claims_v2 WHERE request_id=? AND attempt_id=?)").bind(visit.reviewNote,requestId,requestId,attemptId));
  await db.batch(statements);
  const recorded = await db.prepare(
    "SELECT device_id, checkin_date_jst FROM checkin_claims_v2 WHERE request_id = ?"
  ).bind(requestId).first();
  if (!recorded) {
    const duplicate=await db.prepare("SELECT 1 AS present FROM checkin_claims_v2 WHERE device_id=? AND checkin_date_jst=? UNION ALL SELECT 1 FROM checkin_logs WHERE device_id=? AND date(checked_in_at,'+9 hours')=? LIMIT 1").bind(deviceId,dayJst,deviceId,dayJst).first();
    if(!duplicate) return result(403,"checkin_permission_changed","受付条件が変更されました。もう一度お試しください。",{retryable:false});
    const points = await db.prepare("SELECT current_points FROM stamp_points WHERE device_id = ?").bind(deviceId).first();
    return { status: 409, body: { error: "already checked in today", current_points: points ? points.current_points : 0 } };
  }
  if (recorded.device_id !== deviceId || recorded.checkin_date_jst !== dayJst) {
    return { status: 400, body: { error: "request_id reused" } };
  }
  const points = await db.prepare(
    "SELECT current_points FROM stamp_points WHERE device_id = ?"
  ).bind(deviceId).first();
  return { status: 200, body: { ok: true, location: spotName,
    current_points: points ? points.current_points : 0 } };
}

const CHECKIN_TIME_POLICY = Object.freeze({ maxAgeMs: 90 * 86400000, maxFutureMs: 5 * 60000 });
class InvalidPayload extends Error {}
async function readBody(request) {
  try { const body = await request.json(); if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error(); return body; }
  catch (_) { throw new InvalidPayload(); }
}

// 旧アプリ（request_id 無し）の特典操作。
// 本文は {device_id} のみで、同一操作の全リクエストがバイト単位で同一になる。
// そのため「遅延した再送」と「新しい意思」をサーバー側で区別する材料が存在しない。
// 時間窓で推測するのは誤吸収・誤消費の両方を生むだけなので採用しない。
// 方針: 状態を変えない操作だけを従来どおり返し、状態を変え得る操作は一切実行せず
//       HTTP 426 でアプリ更新を要求する（fail-closed）。ポイント・クーポンは保持される。
async function legacyCouponOperation(db, action, device) {
  const redeem = action === "redeem";
  const snapshot = await db.prepare(
    "SELECT current_points, total_redeemed, megami_coupon_active FROM stamp_points WHERE device_id = ?"
  ).bind(device).first();
  const state = {
    current_points: toSafeInt(snapshot?.current_points) ?? 0,
    total_redeemed: toSafeInt(snapshot?.total_redeemed) ?? 0,
    megami_coupon_active: toSafeInt(snapshot?.megami_coupon_active) ?? 0
  };
  // 以下3つは「どちらの解釈でも結果が同じ＝状態を変えない」ため、旧UIの文言を保ったまま返せる。
  if (redeem && state.megami_coupon_active === 1) {
    return { status: 409, body: { ok: false, legacy: true, code: "coupon_already_active",
      error: "女神のほほえみクーポンはすでに受け取り済みです。クーポンをご利用ください。", ...state } };
  }
  if (redeem && state.current_points < 20) {
    return { status: 400, body: { ok: false, legacy: true, code: "insufficient_points",
      error: "ポイントが20ポイント未満です。", ...state } };
  }
  if (!redeem && state.megami_coupon_active === 0) {
    return { status: 409, body: { ok: false, legacy: true, code: "coupon_not_active",
      error: "有効な女神のほほえみクーポンがありません。", ...state } };
  }
  // ここに来る要求は状態を変え得る＝再送か新規意思かを識別できない。実行しない。
  return { status: 426, body: { ok: false, legacy: true, retryable: false, code: "app_update_required",
    error: "このアプリでは特典の受け取り・利用を実行できません。アプリを最新版に更新してください。ポイントとクーポンはそのまま残っています。",
    ...state } };
}

// 台帳挿入・残高更新・応答用の読み取りを1つのD1トランザクション（batch）で行う。
// 旧アプリ経路は legacyCouponOperation（fail-closed）が担当し、ここには到達しない。
async function applyCouponOperation(db, action, body) {
  const { device_id: device } = body;
  if (typeof device !== "string" || !device.trim() || device.length > 128) {
    return { status: 400, body: { code: "invalid_device_id", error: "device_id が不正です。" } };
  }
  const redeem = action === "redeem";
  const rawRequestId = body.request_id;
  const hasRequestId = typeof rawRequestId === "string" && rawRequestId.length > 0;

  if (!hasRequestId) return legacyCouponOperation(db, action, device);

  const generation = toSafeInt(body.coupon_generation);
  if (!REQUEST_ID_RE.test(rawRequestId) || generation === null || generation < 0) {
    return { status: 400, body: { code: "coupon_operation_id_required", error: "アプリを更新してから特典を操作してください。" } };
  }
  const requestId = rawRequestId;
  const eligibility = redeem
    ? "current_points >= 20 AND COALESCE(megami_coupon_active, 0) = 0"
    : "megami_coupon_active = 1";
  const update = redeem
    ? "current_points = current_points - 20, total_redeemed = COALESCE(total_redeemed, 0) + 1, megami_coupon_active = 1"
    : "megami_coupon_active = 0";
  const attempt = crypto.randomUUID();
  const [, , recorded, state] = await db.batch([
    db.prepare(
      "INSERT INTO coupon_operations_v1 (device_id, operation, request_id, coupon_generation, attempt_id) " +
      "SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM stamp_points WHERE device_id = ? " +
      "AND COALESCE(total_redeemed, 0) = ? AND " + eligibility + ") ON CONFLICT DO NOTHING"
    ).bind(device, action, requestId, generation, attempt, device, generation),
    db.prepare(
      "UPDATE stamp_points SET " + update + " WHERE device_id = ? AND EXISTS (" +
      "SELECT 1 FROM coupon_operations_v1 WHERE device_id = ? AND operation = ? AND request_id = ? AND attempt_id = ?)"
    ).bind(device, device, action, requestId, attempt),
    db.prepare("SELECT coupon_generation, attempt_id FROM coupon_operations_v1 WHERE device_id = ? AND operation = ? AND request_id = ?")
      .bind(device, action, requestId),
    db.prepare("SELECT current_points, total_redeemed, megami_coupon_active FROM stamp_points WHERE device_id = ?")
      .bind(device)
  ]);
  const operation = recorded.results[0];
  if (!operation || toSafeInt(operation.coupon_generation) !== generation) {
    // 台帳にこの世代の行が無い＝世代が進んでいる／条件を満たさない／同じrequest_idを別世代で再利用した。
    // いずれも状態は変更していない。
    return { status: 409, body: { code: "coupon_state_conflict", error: "特典の状態が変わりました。残高を更新してご確認ください。" } };
  }
  const current = state.results[0];
  return { status: 200, body: { ok: true, replayed: operation.attempt_id !== attempt,
    current_points: current?.current_points ?? 0, total_redeemed: current?.total_redeemed ?? 0,
    megami_coupon_active: current?.megami_coupon_active ?? 0 } };
}
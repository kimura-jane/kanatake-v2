/* 来店ポイント: オフライン仮受付キュー (v1)
 * サーバー反映前にポイント残高を増やさない。
 * Cloudflare 側には POST /checkin-v2 と request_id による冪等処理が必要。
 */
(function () {
  "use strict";

  const STORAGE_KEY = "kanatake_pending_checkins_v1";
  const CHECKIN_URL = "https://kanatake-api.la-kofu.workers.dev/checkin-v2";
  // 最大90日分の仮受付を保持できるよう余裕を確保。
  // 不受理記録は証拠として保持し、仮受付件数の上限には含めない。
  const MAX_PENDING_RECORDS = 180;
  const TIMEOUT_MS = 10000;
  let savedState = null;
  let storageLock = Promise.resolve();
  let flushPromise = null;
  let enqueuedDuringFlush = false;

  function dateInJst(value) {
    return new Date(value.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }

  function preferences() {
    if (window.Capacitor && window.Capacitor.isNativePlatform &&
        window.Capacitor.isNativePlatform() && window.Capacitor.Plugins) {
      return window.Capacitor.Plugins.Preferences || null;
    }
    return null;
  }

  function decode(raw) {
    if (!raw) return null;
    try {
      const obj = JSON.parse(raw);
      if (!obj || !Array.isArray(obj.records) || !Number.isFinite(obj.revision)) return null;
      return {
        revision: obj.revision,
        records: obj.records.filter(function (item) {
          return item && typeof item.id === "string" &&
            typeof item.device_id === "string" &&
            typeof item.qr_data === "string" &&
            typeof item.scanned_date_jst === "string";
        })
      };
    } catch (_) {
      return null;
    }
  }

  async function loadState() {
    if (savedState) return savedState;
    let local = null;
    let native = null;
    try { local = decode(localStorage.getItem(STORAGE_KEY)); } catch (_) {}
    const prefs = preferences();
    if (prefs) {
      try {
        const result = await prefs.get({ key: STORAGE_KEY });
        native = decode(result.value);
      } catch (_) {}
    }
    if (local && native) {
      savedState = native.revision > local.revision ? native : local;
    } else {
      savedState = local || native || { revision: 0, records: [] };
    }
    return savedState;
  }

  async function storeRecords(records) {
    const previous = await loadState();
    const state = {
      revision: Math.max(Date.now(), previous.revision + 1),
      records: records
    };
    const raw = JSON.stringify(state);
    let persisted = false;
    try {
      localStorage.setItem(STORAGE_KEY, raw);
      persisted = true;
    } catch (_) {}
    const prefs = preferences();
    if (prefs) {
      try {
        await prefs.set({ key: STORAGE_KEY, value: raw });
        persisted = true;
      } catch (_) {}
    }
    if (!persisted) throw new Error("仮受付の保存領域を利用できません");
    savedState = state;
  }

  function serialized(task) {
    const run = () => {
      if (navigator.locks?.request && !preferences()) {
        return navigator.locks.request(STORAGE_KEY, () => { savedState = null; return task(); });
      }
      return task();
    };
    const work = storageLock.then(run, run);
    storageLock = work.catch(function () {});
    return work;
  }

  async function pendingRecords() {
    return serialized(async function () {
      const state = await loadState();
      return state.records.map(function (record) { return Object.assign({}, record); });
    });
  }

  async function enqueue(input) {
    return serialized(async function () {
      const state = await loadState();
      if (!input) throw new Error("来店記録がありません");
      const method = input.checkin_method || "qr";
      const qr = method === "nfc" ? "" : input.qr_data;
      if (method !== "qr" && method !== "nfc") throw new Error("受付方法が不正です");
      if (method === "qr" && (typeof qr !== "string" || !qr.trim() || qr.length > 4096)) {
        throw new Error("QRコードの内容を読み取れませんでした");
      }
      if (method === "nfc" && (!/^[0-9a-f]{14}$/.test(input.nfc_uid || "") ||
          !/^[0-9a-f]{6}$/.test(input.nfc_counter || "") ||
          !/^[0-9a-f]{64}$/.test(input.nfc_token || "") ||
          !["ios_background","ios_reader","android_webnfc"].includes(input.nfc_source))) {
        throw new Error("NFCタグを読み取れませんでした");
      }
      if (!input.device_id) throw new Error("端末IDを取得できませんでした");
      // Preserve the native receipt day across midnight and use its UUID for safe retries.
      const background = method === "nfc" && input.nfc_source === "ios_background";
      const timestamp = background ? Date.parse(input.nfc_received_at) : NaN;
      if (background && (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.nfc_event_id || "") ||
          !Number.isFinite(timestamp) || Math.abs(timestamp - Date.now()) > 120000)) {
        throw new Error("タグをもう一度読み取ってください");
      }
      const now = background ? new Date(timestamp) : new Date();
      const day = dateInJst(now);
      const existing = state.records.find(function (item) {
        return item.device_id === input.device_id &&
          item.scanned_date_jst === day && item.status === "pending" &&
          ((method === "qr" && (item.checkin_method || "qr") === "qr") ||
           (method === "nfc" && item.checkin_method === "nfc" &&
            item.nfc_source === input.nfc_source && item.nfc_uid === input.nfc_uid &&
            item.nfc_token === input.nfc_token && item.nfc_counter === input.nfc_counter));
      });
      if (existing) return { record: Object.assign({}, existing), duplicate: true };
      if (state.records.filter(function (item) { return item.status === "pending" || item.status === "review"; }).length >= MAX_PENDING_RECORDS) {
        throw new Error("未確定の来店記録が多すぎます。通信回復後に再度お試しください");
      }
      const record = {
        id: background ? input.nfc_event_id : crypto.randomUUID(),
        device_id: input.device_id,
        qr_data: qr,
        checkin_method: method,
        ...(method === "nfc" ? {nfc_uid:input.nfc_uid,nfc_counter:input.nfc_counter,nfc_token:input.nfc_token,nfc_source:input.nfc_source} : {}),
        scanned_at: now.toISOString(),
        scanned_date_jst: day,
        spot_name: typeof input.spot_name === "string" ? input.spot_name : "",
        status: "pending"
      };
      await storeRecords(state.records.concat(record));
      if (flushPromise) enqueuedDuringFlush = true;
      return { record: Object.assign({}, record), duplicate: false };
    });
  }

  async function submit(record) {
    if (navigator.onLine === false) return { status: "pending" };
    let controller = null;
    let timeout = null;
    try {
      if (typeof AbortController !== "undefined") {
        controller = new AbortController();
        timeout = setTimeout(function () { controller.abort(); }, TIMEOUT_MS);
      }
      const res = await fetch(CHECKIN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          device_id: record.device_id,
          request_id: record.id,
          qr_data: record.qr_data,
          checkin_method: record.checkin_method || "qr",
          review_protocol: 2,
          ...(record.checkin_method === "nfc" ? {nfc_uid:record.nfc_uid,nfc_counter:record.nfc_counter,nfc_token:record.nfc_token,nfc_source:record.nfc_source} : {}),
          scanned_at: record.scanned_at,
          scanned_date_jst: record.scanned_date_jst,
          spot_name: record.spot_name,
          // Even pre-upgrade queued records do not forward GPS coordinates.
          latitude: null,
          longitude: null,
          accuracy: null
        }),
        signal: controller ? controller.signal : undefined
      });
      const data = await res.json().catch(function () { return null; });
      if (!data || typeof data !== "object" || Array.isArray(data)) return { status: "pending" };
      if (res.ok && data.ok !== true && data.code !== "checkin_pending_review") return { status: "pending" };
      // NFC-only pause: keep this request intact, but let later QR records sync.
      if (record.checkin_method === "nfc" && res.status === 503 &&
          data.code === "nfc_not_enabled" && data.retryable === true) {
        return { status: "nfc_paused" };
      }
      if ((res.status === 202 || res.status === 403) && data.code === "checkin_pending_review") {
        return { status: "review", error: String(data.error || "店舗で確認中です") };
      }
      if (res.ok && data.ok === true && Number.isSafeInteger(data.current_points) && data.current_points >= 0) {
        return { status: "confirmed", points: data.current_points };
      }
      if (res.ok && data.ok === true) return { status: "pending" };
      if (res.status === 409 && data.error === "already checked in today") {
        return { status: "already", points: data.current_points };
      }
      // A retry request or an incomplete error envelope is not a final refusal.
      if (data.retryable === true || data.ok === true ||
          (!String(data.code || "").trim() && !String(data.error || "").trim())) {
        return { status: "pending" };
      }
      // 新APIの公開前は仮受付を保持し、本番の旧APIに送信しない。
      if (res.status === 404 || res.status === 408 || res.status === 425 ||
          res.status === 429 || res.status >= 500) {
        return { status: "pending" };
      }
      // 期限超過の受付は削除せず、利用者が日時と理由を確認できるようにする。
      return {
        status: "rejected",
        error: res.status === 403 && (data.code === "checkin_expired" || data.error === "checkin_expired")
          ? String(data.error && data.error !== "checkin_expired" ? data.error : "受付期限（90日）を過ぎています。店舗にご確認ください。")
          : String(data.error || "サーバーで受付できませんでした")
      };
    } catch (_) {
      return { status: "pending" };
    } finally {
      if (timeout !== null) clearTimeout(timeout);
    }
  }

  async function flushCore() {
    const result = { confirmed: [], already: [], rejected: [], reviewing: [], pending: 0 };
    const snapshot = await pendingRecords();
    for (const record of snapshot) {
      if (record.status !== "pending" && record.status !== "review") continue;
      const outcome = await submit(record);
      if (outcome.status === "nfc_paused") continue;
      // API停止中は次の受付にも連続送信せず、次回の通信回復まで待つ。
      if (outcome.status === "pending") {
        if (record.status === "review") continue;
        result.blocked = true;
        break;
      }
      await serialized(async function () {
        const state = await loadState();
        const index = state.records.findIndex(function (item) { return item.id === record.id; });
        if (index === -1) return;
        const next = state.records.slice();
        if (outcome.status === "confirmed" || outcome.status === "already") {
          next.splice(index, 1);
        } else {
          next[index] = Object.assign({}, next[index], {
            status: outcome.status === "review" ? "review" : "rejected",
            error: outcome.error
          });
          if (outcome.status === "rejected" && record.checkin_method === "nfc") {
            delete next[index].nfc_token;
            delete next[index].nfc_uid;
            delete next[index].nfc_counter;
          }
        }
        await storeRecords(next);
      });
      if (outcome.status === "confirmed") result.confirmed.push({ id: record.id, points: outcome.points });
      if (outcome.status === "already") result.already.push({ id: record.id, points: outcome.points });
      if (outcome.status === "rejected") result.rejected.push({ id: record.id, error: outcome.error });
      if (outcome.status === "review") result.reviewing.push({ id: record.id });
    }
    const left = await pendingRecords();
    result.pending = left.filter(function (item) { return item.status === "pending"; }).length;
    result.rejectedCount = left.filter(function (item) { return item.status === "rejected"; }).length;
    result.reviewCount = left.filter(function (item) { return item.status === "review"; }).length;
    return result;
  }

  // 送信中に新しい受付が追加された場合、最初のスナップショットから
  // 漏れた受付を次のラウンドで送信する（上限2回、無限再送はしない）。
  async function flushRounds() {
    const combined = { confirmed: [], already: [], rejected: [], reviewing: [], pending: 0, rejectedCount: 0, reviewCount: 0 };
    for (let round = 0; round < 2; round++) {
      enqueuedDuringFlush = false;
      const result = await flushCore();
      combined.confirmed.push(...result.confirmed);
      combined.already.push(...result.already);
      combined.rejected.push(...result.rejected);
      combined.reviewing.push(...result.reviewing);
      combined.reviewCount = result.reviewCount;
      combined.pending = result.pending;
      combined.rejectedCount = result.rejectedCount;
      // On resume the previous snapshot may contain no pending rows even as NFC arrives.
      // A new pending row is not proof of a failed request. Retry only if not network-blocked.
      if (!enqueuedDuringFlush || navigator.onLine === false || result.blocked) {
        break;
      }
    }
    return combined;
  }

  function flush() {
    if (!flushPromise) {
      flushPromise = flushRounds().finally(function () { flushPromise = null; });
    }
    return flushPromise;
  }

  window.KanatakeOfflineCheckin = {
    enqueue: enqueue,
    flush: flush,
    pendingRecords: pendingRecords
  };
})();

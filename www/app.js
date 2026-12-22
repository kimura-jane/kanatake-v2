// ===== APNs プッシュ通知（iOSネイティブアプリ用） =====
let apnsListenersInstalled = false;
let apnsRegistration = null;
let finishApnsRegistration = null;
async function initApnsPush(requestPermission = false) {
  if (!window.KanatakePrivacy?.allowed() || !window.Capacitor?.isNativePlatform?.()) return false;
  const push = window.Capacitor.Plugins?.PushNotifications;
  if (!push) return false;
  try {
    if (!apnsListenersInstalled) {
      await push.addListener("registration", async token => {
        if (!window.KanatakePrivacy?.allowed()) { finishApnsRegistration?.(false); return; }
        try {
          const deviceId = await getDeviceIdAsync();
          const res = await fetch("https://kanatae-push.la-kofu.workers.dev/apns-token", {
            method: "POST", headers: {"Content-Type":"application/json"},
            body: JSON.stringify({token:token.value, device_id:deviceId})
          });
          finishApnsRegistration?.(res.ok);
        } catch { finishApnsRegistration?.(false); }
      });
      await push.addListener("registrationError", () => finishApnsRegistration?.(false));
      apnsListenersInstalled = true;
    }
    const permission = requestPermission ? await push.requestPermissions() : await push.checkPermissions();
    if (permission.receive !== "granted" || !window.KanatakePrivacy?.allowed()) return false;
    if (apnsRegistration) return apnsRegistration;
    apnsRegistration = new Promise(resolve => {
      const timer = setTimeout(() => finishApnsRegistration?.(false), 15000);
      finishApnsRegistration = ok => { clearTimeout(timer); finishApnsRegistration = null; resolve(ok); };
      Promise.resolve().then(() => push.register()).catch(() => finishApnsRegistration?.(false));
    });
    try { return await apnsRegistration; }
    finally { apnsRegistration = null; }
  } catch (err) { console.warn("APNs: init error", err); return false; }
}

// ===== 設定 =====
const API_BASE = "https://kanatake-api.la-kofu.workers.dev";
const PUSH_API_BASE = "https://kanatae-push.la-kofu.workers.dev";
const ASSETS_BASE = "https://kimura-jane.github.io/kanatae-app";
const APP_URL = "https://kanatake-v2.pages.dev";
const SHARE_URL = "https://apps.apple.com/app/id6760612778";
const MENU_IMAGE_BASE = "https://raw.githubusercontent.com/kimura-jane/kanatake-v2/main/gazo/";
const SPOTS_FEED_URL = `${ASSETS_BASE}/spots-feed.json`;

const CHOICE_IMAGES = {
  "お茶": "IMG_5006.jpeg",
  "ラムネ": "IMG_5012.jpeg",
  "ダンゴ": "IMG_5007.jpeg"
};

const CHOICE_EMOJI = {
  "お茶": "🍵 お茶",
  "ラムネ": "🥤 ラムネ",
  "ダンゴ": "🍡 ダンゴ"
};

// ===== 出店データ読み込み（spots-feed.json をマスターとして fetch） =====
async function loadSpotsFeed() {
  try {
    const res = await fetch(SPOTS_FEED_URL, { cache: "no-cache" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const feed = await res.json();
    if (!Array.isArray(feed)) throw new Error("feed is not array");

    const dowChars = ["日","月","火","水","木","金","土"];

    // カレンダー用: 年ごと・"6/27(土)" 形式（全件）
    const byYear = {};
    feed.forEach(item => {
      if (!item || !item.date) return;
      const parts = item.date.split("-").map(Number);
      const y = parts[0], m = parts[1], d = parts[2];
      if (!y || !m || !d) return;
      const dow = dowChars[new Date(y, m - 1, d).getDay()];
      if (!byYear[y]) byYear[y] = [];
      byYear[y].push({ ...item, date: `${m}/${d}(${dow})` });
    });
    window.spotsAllByYear = byYear;

    // 今日のJST日付を YYYY-MM-DD で組み立て（toISOStringはUTCになるので使わない）
    const now = new Date();
    const todayISO = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;

    // マップ用: 今日以降のみ・"06/27" 形式
    window.spots = feed
      .filter(item => item && item.date && item.date >= todayISO)
      .map(item => {
        const parts = item.date.split("-").map(Number);
        const y = parts[0], m = parts[1], d = parts[2];
        return {
          ...item,
          date: `${String(m).padStart(2,"0")}/${String(d).padStart(2,"0")}`,
          year: y
        };
      });
  } catch (e) {
    console.error("loadSpotsFeed failed:", e);
    window.spots = [];
    window.spotsAllByYear = {};
  }
}

// ===== ネイティブ判定 =====
function isNativeApp() {
  return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
}

// ===== 端末ID（Preferences + localStorage 二重保存・競合防止ロック付き） =====
const DEVICE_ID_KEY = "kanatake_device_id";
let _deviceIdPromise = null;

async function getDeviceIdAsync() {
  if (_deviceIdPromise) return _deviceIdPromise;
  _deviceIdPromise = _getDeviceIdCore();
  return _deviceIdPromise;
}

async function _getDeviceIdCore() {
  if (isNativeApp() && window.Capacitor.Plugins.Preferences) {
    try {
      var result = await window.Capacitor.Plugins.Preferences.get({ key: DEVICE_ID_KEY });
      if (result.value) {
        // A full WebView store must not replace a valid, native device ID.
        try { localStorage.setItem(DEVICE_ID_KEY, result.value); } catch (_) {}
        try { sessionStorage.setItem(DEVICE_ID_KEY, result.value); } catch (_) {}
        return result.value;
      }
    } catch (e) { console.warn('Preferences get failed:', e); }
  }

  var id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) id = sessionStorage.getItem(DEVICE_ID_KEY);
  if (!id) id = "dev_" + crypto.randomUUID();

  localStorage.setItem(DEVICE_ID_KEY, id);
  sessionStorage.setItem(DEVICE_ID_KEY, id);

  if (isNativeApp() && window.Capacitor.Plugins.Preferences) {
    try {
      await window.Capacitor.Plugins.Preferences.set({ key: DEVICE_ID_KEY, value: id });
    } catch (e) { console.warn('Preferences set failed:', e); }
  }

  return id;
}

let DEVICE_ID = localStorage.getItem(DEVICE_ID_KEY) || sessionStorage.getItem(DEVICE_ID_KEY) || "";

// ===== ページナビ =====
const navBtns = document.querySelectorAll(".nav-btn");
const pages = document.querySelectorAll(".page");
let currentPage = "home";
let mapInitialized = false;
let mapInstance = null;

navBtns.forEach(btn => {
  btn.addEventListener("click", () => { switchPage(btn.dataset.page); });
});

function switchPage(page) {
  if (currentPage === "qr" && page !== "qr") { window.KanatakeVisit?.leave(); stopVisitQrScanner(); }
  currentPage = page;
  navBtns.forEach(b => b.classList.toggle("active", b.dataset.page === page));
  pages.forEach(p => p.classList.toggle("active", p.id === `page-${page}`));

  if (page === "home" && !mapInitialized) {
    setTimeout(() => { initMap(); mapInitialized = true; }, 100);
  }
  if (page === "home" && mapInstance) {
    setTimeout(() => mapInstance.invalidateSize(), 100);
  }
  if (page === "reviews") loadReviews();
  if (page === "qr" && window.KanatakePrivacy?.allowed()) { loadCheckinHistory(); loadPoints(); window.KanatakeVisit?.enter(); }
  if (page === "coupon" && window.KanatakePrivacy?.allowed()) {
    loadMyCoupons();
    updateCouponOperationDisplay();
  }

  const pageEl = document.getElementById(`page-${page}`);
  if (pageEl) pageEl.scrollTop = 0;
}

// ===== 初期化 =====
document.addEventListener("DOMContentLoaded", async () => {
  const consent = window.KanatakePrivacy?.allowed() === true;
  DEVICE_ID = consent ? await getDeviceIdAsync() : await window.KanatakePrivacy.existingId();
  // Connect before asking for the feed or registration: a cold NFC launch may be offline.
  initStampGrid();
  if (consent) window.KanatakeVisit?.init(DEVICE_ID, async (payload, afterStore) => {
    if (currentPage !== "qr") switchPage("qr");
    await stopVisitQrScanner();
    return processCheckin(null, payload, afterStore);
  }, message => {
    if (currentPage !== "qr") switchPage("qr");
    const status = document.getElementById("qr-result");
    status.className = "result-text";
    status.textContent = message + (window.KanatakeVisit.qrAllowed() ? "QRコードでも受付できます。" : "店舗にご確認ください。");
  }, async () => {
    if (qrStarting || qrProcessing) return false;
    await stopVisitQrScanner();
    return !qrStarting && !qrProcessing;
  }, () => {
    if (currentPage !== "qr") switchPage("qr");
    document.getElementById("nfc-visit-message").textContent = "店頭タグにもう一度かざしてください";
  }).catch(() => console.warn("visit initialization failed"));
  const registration = consent ? registerDevice() : Promise.resolve();
  await loadSpotsFeed();

  await registration;
  document.getElementById("device-id-display").textContent = DEVICE_ID || "未登録";
  document.getElementById("device-id-copy-btn").disabled = !DEVICE_ID;

  if (consent && isNativeApp()) {
    setupNativePushUI();
  }

  if (consent) { await loadPoints(); await updateCouponOperationDisplay(); }
  await loadNotices();
  initMenuModal();

  initCalendarRangeAndStartMonth();
  renderCalendar();

  setTimeout(() => {
    if (!mapInitialized) { initMap(); mapInitialized = true; }
  }, 300);

  if (consent) {
    await checkWelcomeCoupon();
    await checkBirthdayCoupon();
    await loadMyCoupons();
    await loadBirthMonth();
  }

  // ★ サーバーから通知設定を読み込んでUIに反映してから syncPlaceUI
  if (consent) {
    await loadPushSettings();
    syncPlaceUI();
    if (isNativeApp() && document.getElementById("push_on").checked) await initApnsPush(false);
  }

  if (!isNativeApp()) {
    registerSW().catch(() => {});
  }
});

// ===== メニュー拡大モーダル =====
function initMenuModal() {
  const modal = document.getElementById("menuModal");
  const modalImg = document.getElementById("menuModalImg");
  const modalName = document.getElementById("menuModalName");
  const closeBtn = document.getElementById("menuModalClose");
  if (!modal || !modalImg || !closeBtn) return;

  document.querySelectorAll(".menu-hotspot").forEach(el => {
    el.addEventListener("click", () => {
      const file = el.dataset.menu;
      const name = el.dataset.name;
      if (!file) return;
      modalImg.src = MENU_IMAGE_BASE + file + ".jpeg";
      modalImg.alt = name;
      modalName.textContent = name;
      modal.classList.add("active");
    });
  });

  document.querySelectorAll(".menu-noriben-item").forEach(el => {
    el.addEventListener("click", () => {
      const file = el.dataset.menu;
      const name = el.dataset.name;
      if (!file) return;
      modalImg.src = MENU_IMAGE_BASE + file + ".jpeg";
      modalImg.alt = name;
      modalName.textContent = name;
      modal.classList.add("active");
    });
  });

  closeBtn.addEventListener("click", () => {
    modal.classList.remove("active");
  });
  modal.addEventListener("click", (e) => {
    if (e.target === modal) {
      modal.classList.remove("active");
    }
  });
}

// ===== ネイティブアプリ用: Push UI =====
function setupNativePushUI() {
  var pushBtn = document.getElementById("pushBtn");
  if (pushBtn) {
    pushBtn.textContent = "通知設定を保存";
    pushBtn.replaceWith(pushBtn.cloneNode(true));
    var newBtn = document.getElementById("pushBtn");
    newBtn.addEventListener("click", saveApnsSettings);
  }

  var pushStatus = document.getElementById("pushStatus");
  if (pushStatus) {
    pushStatus.className = "result-text";
    pushStatus.textContent = "通知をONにして「通知設定を保存」を押してください";
  }
}

// ===== ★ サーバーから通知設定を読み込んでUIに反映 =====
async function loadPushSettings() {
  try {
    // ネイティブアプリ → APNs設定を取得
    if (isNativeApp()) {
      var res = await fetch(PUSH_API_BASE + "/apns-settings?device_id=" + encodeURIComponent(DEVICE_ID));
      var data = await res.json();
      if (!data.ok || !data.registered) return;

      // ON/OFF 復元
      if (data.pushOn) {
        document.getElementById("push_on").checked = true;
      } else {
        document.getElementById("push_off").checked = true;
      }

      // 時間 復元
      if (data.hour === 18 || data.hour === 21) {
        var hourRadio = document.querySelector('input[name="notifyHour"][value="' + data.hour + '"]');
        if (hourRadio) hourRadio.checked = true;
      }

      // 場所 復元
      var places = data.places || [];
      var hasOff = places.indexOf("off") !== -1;
      if (!hasOff && places.length > 0) {
        document.getElementById("place_custom").checked = true;
        document.querySelectorAll(".placeChk").forEach(function(chk) {
          chk.checked = places.indexOf(chk.value) !== -1;
        });
      } else {
        document.getElementById("place_all").checked = true;
      }

      // ステータス表示を更新
      var pushStatus = document.getElementById("pushStatus");
      if (pushStatus) {
        if (data.pushOn) {
          pushStatus.className = "result-text success";
          pushStatus.textContent = "✅ 通知はONです";
        } else {
          pushStatus.className = "result-text";
          pushStatus.textContent = "通知をONにして「通知設定を保存」を押してください";
        }
      }
      return;
    }

    // ブラウザ（Web Push） → subscription があれば KV から取得
    if ("serviceWorker" in navigator && "PushManager" in window) {
      var reg = await navigator.serviceWorker.ready;
      var existingSub = await reg.pushManager.getSubscription();
      if (!existingSub) return;

      var res2 = await fetch(PUSH_API_BASE + "/subs/get", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: existingSub.endpoint })
      });
      var data2 = await res2.json();
      if (!data2.ok || !data2.record) return;

      var rec = data2.record;

      // ON/OFF 復元
      var recPlaces = rec.places || [];
      var isOff = recPlaces.indexOf("off") !== -1;
      if (!isOff && rec.hour) {
        document.getElementById("push_on").checked = true;
      } else {
        document.getElementById("push_off").checked = true;
      }

      // 時間 復元
      if (rec.hour === 18 || rec.hour === 21) {
        var hourRadio2 = document.querySelector('input[name="notifyHour"][value="' + rec.hour + '"]');
        if (hourRadio2) hourRadio2.checked = true;
      }

      // 場所 復元
      if (!isOff && recPlaces.length > 0) {
        document.getElementById("place_custom").checked = true;
        document.querySelectorAll(".placeChk").forEach(function(chk) {
          chk.checked = recPlaces.indexOf(chk.value) !== -1;
        });
      } else {
        document.getElementById("place_all").checked = true;
      }
    }
  } catch (e) {
    console.warn("loadPushSettings failed:", e);
  }
}

// ===== APNs 設定保存（ON/OFF + placeMode方式） =====
async function saveApnsSettings() {
  if (!window.KanatakePrivacy?.allowed()) return;
  var statusEl = document.getElementById("pushStatus");
  statusEl.className = "result-text loading";
  statusEl.textContent = "⏳ 保存中…";

  try {
    var pushOnOff = (document.querySelector('input[name="pushOnOff"]:checked') || {}).value || "off";

    if (pushOnOff === "off") {
      var res = await fetch(PUSH_API_BASE + "/apns-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_id: DEVICE_ID, hour: null, places: ["off"] })
      });
      var data = await res.json();
      statusEl.className = data.ok ? "result-text success" : "result-text error";
      statusEl.textContent = data.ok ? "✅ 通知をOFFにしました" : "通知設定を保存できませんでした。（PUSH-06）";
      return;
    }

    var hour = document.querySelector('input[name="notifyHour"]:checked');
    var hourVal = hour ? parseInt(hour.value) : 21;

    var placeMode = (document.querySelector('input[name="placeMode"]:checked') || {}).value || "all";
    var places;
    if (placeMode === "all") {
      places = [];
    } else {
      places = [...document.querySelectorAll(".placeChk:checked")].map(function(x) { return x.value; });
      if (places.length === 0) {
        statusEl.className = "result-text error";
        statusEl.textContent = "❌ 通知する場所を1つ以上選んでください";
        return;
      }
    }

    if (!(await initApnsPush(true))) {
      statusEl.className = "result-text error";
      statusEl.textContent = "通知を登録できませんでした。通知の許可と通信状態をご確認ください。（PUSH-04）";
      return;
    }
    var res2 = await fetch(PUSH_API_BASE + "/apns-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: DEVICE_ID, hour: hourVal, places: places })
    });
    var data2 = await res2.json();
    if (data2.ok) {
      statusEl.className = "result-text success";
      statusEl.textContent = "✅ 通知設定を保存しました！";
    } else {
      statusEl.className = "result-text error";
      statusEl.textContent = "通知設定を保存できませんでした。（PUSH-06）";
    }
  } catch (e) {
    statusEl.className = "result-text error";
    statusEl.textContent = "通信できませんでした。通信状態をご確認ください。（PUSH-05）";
  }
}

// ===== 通知 UI 制御（ON/OFF → 詳細表示、placeMode ラジオで場所切替） =====
function syncPlaceUI() {
  var pushOnOffRadios = document.querySelectorAll('input[name="pushOnOff"]');
  var detailArea = document.getElementById("pushSettingsDetail");
  var placeModeRadios = document.querySelectorAll('input[name="placeMode"]');
  var placeChks = document.querySelectorAll(".placeChk");
  var placeList = document.getElementById("placeList");

  function applyOnOff() {
    var val = (document.querySelector('input[name="pushOnOff"]:checked') || {}).value || "off";
    if (detailArea) {
      detailArea.style.display = (val === "on") ? "block" : "none";
    }
  }

  function applyPlaceMode() {
    var mode = (document.querySelector('input[name="placeMode"]:checked') || {}).value || "all";
    if (mode === "custom") {
      placeChks.forEach(function(c) { c.disabled = false; });
      if (placeList) placeList.style.opacity = "1";
    } else {
      placeChks.forEach(function(c) { c.disabled = true; c.checked = false; });
      if (placeList) placeList.style.opacity = "0.4";
    }
  }

  pushOnOffRadios.forEach(function(r) {
    r.addEventListener("change", applyOnOff);
  });

  placeModeRadios.forEach(function(r) {
    r.addEventListener("change", applyPlaceMode);
  });

  applyOnOff();
  applyPlaceMode();
}

// ===== デバイス登録 =====
async function registerDevice() {
  try {
    await fetch(`${API_BASE}/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: DEVICE_ID })
    });
  } catch (e) { console.warn("device register failed:", e); }
}

// ===== お知らせ =====
let noticesShowAll = false;

async function loadNotices() {
  const el = document.getElementById("notices-list");
  const moreBtn = document.getElementById("notices-more-btn");
  try {
    const res = await fetch(`${API_BASE}/notices?all=1`);
    const data = await res.json();
    if (!data.notices || data.notices.length === 0) {
      el.innerHTML = '<p class="loading-text">お知らせはありません</p>';
      moreBtn.style.display = "none";
      return;
    }

    const notices = data.notices;
    const latest = notices[0];
    const older = notices.slice(1);

    let html = "";

    const latestBodyHtml = renderNoticeBody(latest.body);
    html += `
      <div class="notice-item">
        <span class="notice-date">${formatDate(latest.created_at)}</span>
        <div class="notice-body">${latestBodyHtml}</div>
      </div>
    `;

    if (older.length > 0) {
      html += `
        <div id="notices-older-toggle" class="notices-older-toggle">▼ 過去のお知らせ（${older.length}件）</div>
        <div id="notices-older-list" class="notices-older-list" style="display:none;">
      `;
      older.forEach(n => {
        const bodyHtml = renderNoticeBody(n.body);
        html += `
          <div class="notice-item">
            <span class="notice-date">${formatDate(n.created_at)}</span>
            <div class="notice-body">${bodyHtml}</div>
          </div>
        `;
      });
      html += `</div>`;
    }

    el.innerHTML = html;
    moreBtn.style.display = "none";

    const toggle = document.getElementById("notices-older-toggle");
    if (toggle) {
      toggle.addEventListener("click", function() {
        const list = document.getElementById("notices-older-list");
        if (list.style.display === "none") {
          list.style.display = "block";
          toggle.textContent = "▲ 過去のお知らせを閉じる";
        } else {
          list.style.display = "none";
          toggle.textContent = "▼ 過去のお知らせ（" + older.length + "件）";
        }
      });
    }

    if (el.querySelector(".twitter-tweet")) loadTwitterWidget();
  } catch (e) {
    el.innerHTML = '<p class="loading-text">読み込みに失敗しました。通信状態をご確認ください。（NOTICE-01）</p>';
  }
}

// ★★★ お知らせ本文レンダリング（X埋め込み維持＋URL自動リンク化） ★★★
function renderNoticeBody(text) {
  if (!text) return "";
  const escaped = escapeHtml(text);

  // ① まずXツイートURLを検出してプレースホルダに退避（<a>化されないように）
  const tweetPlaceholders = [];
  const xRegex = /https?:\/\/(x\.com|twitter\.com)\/\w+\/status\/(\d+)[^\s]*/g;
  let step1 = escaped.replace(xRegex, (url) => {
    const idx = tweetPlaceholders.length;
    tweetPlaceholders.push(`<div class="notice-embed"><blockquote class="twitter-tweet"><a href="${url}"></a></blockquote></div>`);
    return `\u0000TWEET${idx}\u0000`;
  });

  // ② それ以外の URL をリンク化（末尾の句読点はリンク対象外）
  const urlRegex = /(https?:\/\/[^\s<>"']+)/g;
  let step2 = step1.replace(urlRegex, (url) => {
    const trailing = url.match(/[。、.,\)\]!?]+$/);
    let cleanUrl = url;
    let tail = "";
    if (trailing) {
      cleanUrl = url.slice(0, -trailing[0].length);
      tail = trailing[0];
    }
    return `<a href="${cleanUrl}" target="_blank" rel="noopener noreferrer" class="notice-link">${cleanUrl}</a>${tail}`;
  });

  // ③ プレースホルダをツイート埋め込みに戻す
  return step2.replace(/\u0000TWEET(\d+)\u0000/g, (_, i) => tweetPlaceholders[Number(i)]);
}

// ★★★ お知らせ内リンクのタップ処理（ネイティブアプリでは外部ブラウザで開く） ★★★
document.addEventListener("click", (e) => {
  const a = e.target.closest("a.notice-link");
  if (!a) return;
  const url = a.getAttribute("href");
  if (!url) return;
  if (!isNativeApp()) return; // Web ではデフォルト動作
  e.preventDefault();
  const Browser = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser;
  if (Browser && Browser.open) {
    Browser.open({ url: url });
  } else {
    window.open(url, "_system");
  }
});

function loadTwitterWidget() {
  if (window.twttr) { window.twttr.widgets.load(); return; }
  const s = document.createElement("script");
  s.src = "https://platform.twitter.com/widgets.js";
  s.async = true;
  document.head.appendChild(s);
}

document.getElementById("notices-more-btn").addEventListener("click", () => {
  noticesShowAll = true;
  loadNotices();
});

// ===== スタンプ / ポイント =====
let megamiCouponActive = false;
let couponGeneration = null;
let couponOperationBusy = false;

function initStampGrid() {
  const grid = document.getElementById("stamp-grid");
  let html = "";
  for (let i = 0; i < 20; i++) {
    html += `<div class="stamp-dot" data-index="${i}"></div>`;
  }
  grid.innerHTML = html;
}

function applyPointsState(data) {
  if (!data || !Number.isSafeInteger(data.current_points) ||
      data.current_points < 0 || !Number.isSafeInteger(data.total_redeemed) ||
      data.total_redeemed < 0) return false;
  couponGeneration = data.total_redeemed;
  megamiCouponActive = !!data.megami_coupon_active;
  updateStampUI(data.current_points);
  document.getElementById("points-load-status")?.replaceChildren();
  updateMegamiCouponUI();
  return true;
}

let pointsSequence = 0;
async function fetchPointsSnapshot() {
  const sequence = ++pointsSequence;
  const res = await fetch(`${API_BASE}/points`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ device_id: DEVICE_ID })
  });
  if (!res.ok) throw new Error("points HTTP " + res.status);
  const data = await res.json();
  if (sequence !== pointsSequence) throw new Error("superseded points response");
  if (!applyPointsState(data)) throw new Error("invalid points response");
  return data;
}

async function loadPoints() {
  try {
    await fetchPointsSnapshot();
    return true;
  } catch (e) {
    console.warn("load points failed:", e);
    if (e?.message !== "superseded points response") {
      const status = document.getElementById("points-load-status");
      if (status) status.textContent = "最新のポイントを確認できませんでした。通信状態をご確認ください。（PTS-01）";
    }
    return false;
  }
}

function updateStampUI(points) {
  document.getElementById("stamp-current").textContent = points;
  const dots = document.querySelectorAll(".stamp-dot");
  dots.forEach((dot, i) => { dot.classList.toggle("filled", i < points); });
  document.getElementById("redeem-btn").style.display = (points >= 20 && !megamiCouponActive) ? "block" : "none";
}

function updateMegamiCouponUI() {
  document.getElementById("megami-coupon-area").style.display = megamiCouponActive ? "block" : "none";
}

// 「使用済み」は店頭操作のため自動再送しない。通信復旧後も利用者が明示して再確認する。
async function updateCouponOperationDisplay() {
  const status = document.getElementById("coupon-operation-status");
  const retry = document.getElementById("coupon-operation-retry");
  const couponPanel = document.getElementById("coupon-operation-panel-coupon");
  const couponNote = document.getElementById("coupon-operation-status-coupon");
  if (!status || !retry || !window.KanatakeCouponOperations || !DEVICE_ID) return;
  try {
    const pending = await window.KanatakeCouponOperations.get(DEVICE_ID);
    retry.style.display = pending ? "block" : "none";
    status.textContent = pending
      ? "前回の" + (pending.action === "redeem" ? "特典交換" : "クーポン使用") +
        "を確認できていません。再確認してください。"
      : "";
    retry.textContent = pending ? "前回の操作を再確認" : "";
    if (couponPanel) couponPanel.style.display = pending ? "block" : "none";
    if (couponNote) couponNote.textContent = status.textContent;
    if (pending) document.getElementById("redeem-btn").style.display = "none";
  } catch (e) {
    status.textContent = "特典操作の保存状態を確認できません。店舗にご確認ください。（CPN-10）";
    retry.style.display = "none";
    if (couponPanel) couponPanel.style.display = "none";
  }
}

async function runCouponOperation(action) {
  if (couponOperationBusy) return;
  const store = window.KanatakeCouponOperations;
  if (!store || !DEVICE_ID) {
    alert("特典操作の準備ができませんでした。アプリを再起動してください。（CPN-01）");
    return;
  }
  couponOperationBusy = true;
  const redeemButton = document.getElementById("redeem-btn");
  const useButton = document.getElementById("megami-use-btn");
  redeemButton.disabled = true;
  useButton.disabled = true;
  try {
    const pending = await store.get(DEVICE_ID);
    if (pending && pending.action !== action) {
      alert("前回の特典操作が未確認です。先に「前回の操作を再確認」を押してください。");
      return;
    }
    if (pending) {
      const note = action === "use"
        ? "前回の使用処理を再確認します。店主の目の前で行ってください。"
        : "前回の交換結果を、同じ受付番号で再確認します。";
      if (!confirm(note)) return;
    } else {
      const prompt = action === "redeem"
        ? "20ポイントで「女神のほほえみ」と交換しますか？\n交換後も20ポイントを超えた分は残ります。"
        : "⚠️ 「女神のほほえみ」を使用済みにしますか？\n店主の目の前で押してください。";
      if (!confirm(prompt)) return;
    }

    let operation = pending;
    if (!operation) {
      // 古い世代の操作IDを再利用しないよう、作成直前に最新の残高を読む。
      const points = await fetchPointsSnapshot();
      if (action === "redeem" && (points.current_points < 20 || !!points.megami_coupon_active)) {
        alert("現在は交換できません。ポイントとクーポンの状態をご確認ください。");
        return;
      }
      if (action === "use" && !points.megami_coupon_active) {
        alert("利用できる「女神のほほえみ」クーポンがありません。");
        return;
      }
      const prepared = await store.begin(action, DEVICE_ID, points.total_redeemed);
      operation = prepared.operation;
      // 別の同時操作が開始された場合は混同しない。
      if (operation.action !== action) throw new Error("別の特典操作が未確認です。");
    }

    const url = action === "redeem" ? "/redeem-points" : "/megami-coupon/use";
    let response, data;
    try {
      response = await fetch(API_BASE + url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          device_id: DEVICE_ID,
          request_id: operation.request_id,
          coupon_generation: operation.coupon_generation,
          ...(action === "redeem" ? { required_points: 20 } : {})
        })
      });
      data = await response.json();
    } catch (_) {
      alert("通信結果を確認できませんでした。受付番号を保存しています。次回、同じ操作を再確認してください。（CPN-02）");
      return;
    }
    if (response.ok && data && data.ok === true) {
      await store.finish(operation);
      if (!applyPointsState(data) && !(await loadPoints())) {
        document.getElementById("stamp-current").textContent = "確認中";
        redeemButton.style.display = "none";
      }
      alert(data.replayed
        ? "✅ 前回の操作結果を確認しました。"
        : action === "redeem"
          ? "🎉 特典を交換しました。クーポンタブをご確認ください。"
          : "✅ 使用済みにしました。ありがとうございます！");
    } else if (response.status === 409 || (response.status >= 400 && response.status < 500 &&
               ![408, 425, 429].includes(response.status))) {
      await store.finish(operation);
      await loadPoints();
      alert("特典の状態を更新しました。内容をご確認ください。（CPN-12）");
    } else {
      alert("サーバーの応答を確認できませんでした。操作を保存しています。後で再確認してください。（CPN-03）");
    }
  } catch (e) {
    console.warn("coupon operation failed:", e);
    alert("特典操作を確認できませんでした。前回の操作状態をご確認ください。（CPN-11）");
  } finally {
    couponOperationBusy = false;
    redeemButton.disabled = false;
    useButton.disabled = false;
    await updateCouponOperationDisplay();
  }
}

document.getElementById("redeem-btn").addEventListener("click", function () {
  runCouponOperation("redeem");
});

document.getElementById("megami-use-btn").addEventListener("click", function () {
  runCouponOperation("use");
});

async function retryLastCouponOperation() {
  const store = window.KanatakeCouponOperations;
  if (!store || couponOperationBusy) return;
  try {
    const pending = await store.get(DEVICE_ID);
    if (pending) await runCouponOperation(pending.action);
    else await updateCouponOperationDisplay();
  } catch (e) {
    alert("保存した特典操作を確認できませんでした。（CPN-10）");
  }
}

document.getElementById("coupon-operation-retry")
  .addEventListener("click", retryLastCouponOperation);
document.getElementById("coupon-operation-retry-coupon")
  .addEventListener("click", retryLastCouponOperation);

// ===== カレンダー =====
let currentYear, currentMonth;
let minYM = null, maxYM = null;

function ymToNum(y, m) { return y * 100 + m; }

function clampYM(y, m) {
  if (!minYM || !maxYM) return { y, m };
  const n = ymToNum(y, m);
  if (n < ymToNum(minYM.y, minYM.m)) return { y: minYM.y, m: minYM.m };
  if (n > ymToNum(maxYM.y, maxYM.m)) return { y: maxYM.y, m: maxYM.m };
  return { y, m };
}

function getAllSpotsFlat() {
  if (window.spotsAllByYear && typeof window.spotsAllByYear === "object") {
    const flat = [];
    Object.keys(window.spotsAllByYear).forEach(y => {
      (window.spotsAllByYear[y] || []).forEach(s => flat.push({ ...s, year: Number(y) }));
    });
    return flat;
  }
  if (Array.isArray(window.spots) && window.spots.length) return window.spots;
  return [];
}

function getSpotsForYM(year, month) {
  if (window.spotsAllByYear && window.spotsAllByYear[year]) {
    return window.spotsAllByYear[year].filter(s => {
      const m = (s.date || "").match(/(\d+)\//);
      return m && parseInt(m[1], 10) === month;
    });
  }
  return getAllSpotsFlat().filter(s => {
    if (s.year != null && Number(s.year) !== year) return false;
    const m = (s.date || "").match(/(\d+)\//);
    return m && parseInt(m[1], 10) === month;
  });
}

function getEventsForMonth(year, month) {
  const spots = getSpotsForYM(year, month);
  const events = {};
  spots.forEach(s => {
    const m = (s.date || "").match(/(\d+)\/(\d+)/);
    if (!m) return;
    const d = parseInt(m[2], 10);
    if (!events[d]) events[d] = [];
    events[d].push(s);
  });
  return events;
}

function computeMinMaxYM() {
  const list = getAllSpotsFlat();
  let minN = Infinity, maxN = -Infinity;
  list.forEach(s => {
    const y = Number(s.year);
    if (!isFinite(y)) return;
    const m = (s.date || "").match(/(\d+)\//);
    if (!m) return;
    const month = parseInt(m[1], 10);
    if (month < 1 || month > 12) return;
    const n = ymToNum(y, month);
    if (n < minN) minN = n;
    if (n > maxN) maxN = n;
  });
  if (!isFinite(minN)) { minYM = null; maxYM = null; return; }
  minYM = { y: Math.floor(minN / 100), m: minN % 100 };
  maxYM = { y: Math.floor(maxN / 100), m: maxN % 100 };
}

function initCalendarRangeAndStartMonth() {
  computeMinMaxYM();
  const t = new Date();
  const d = clampYM(t.getFullYear(), t.getMonth() + 1);
  currentYear = d.y;
  currentMonth = d.m;
}

function getShortName(name) {
  const shortcuts = {
    '川口さくら病院': 'さくら病院', '獨協大学 草加キャンパス': '獨協大学',
    'さいたま市役所 浦和本庁舎': 'さいたま市役所', 'ダイナム戸ヶ崎店': 'ダイナム'
  };
  return shortcuts[name] || (name || "").substring(0, 6);
}

function renderCalendar() {
  const title = document.getElementById("calendarTitle");
  const grid = document.getElementById("calendarGrid");
  title.textContent = `${currentYear}年${currentMonth}月`;

  const firstDay = new Date(currentYear, currentMonth - 1, 1);
  const daysInMonth = new Date(currentYear, currentMonth, 0).getDate();
  const startDow = firstDay.getDay();
  const events = getEventsForMonth(currentYear, currentMonth);

  const today = new Date();
  const isCurrentMonth = today.getFullYear() === currentYear && today.getMonth() + 1 === currentMonth;
  const todayDate = today.getDate();

  let html = ["日","月","火","水","木","金","土"].map(d => `<div class="calendar-dow">${d}</div>`).join("");
  for (let i = 0; i < startDow; i++) html += '<div class="calendar-day empty"></div>';

  for (let d = 1; d <= daysInMonth; d++) {
    const hasEvent = !!(events[d] && events[d].length);
    const isToday = isCurrentMonth && d === todayDate;
    let cls = "calendar-day";
    if (hasEvent) cls += " has-event";
    if (isToday) cls += " today";
    const place = hasEvent ? `<div class="calendar-place">${getShortName(events[d][0].name)}</div>` : "";
    html += `<div class="${cls}" data-day="${d}"><span class="calendar-date">${d}</span>${place}</div>`;
  }
  grid.innerHTML = html;

  grid.querySelectorAll(".calendar-day.has-event").forEach(el => {
    el.addEventListener("click", () => {
      const day = parseInt(el.dataset.day, 10);
      showEventModal(day, events[day]);
    });
  });

  const prevBtn = document.getElementById("prevMonth");
  const nextBtn = document.getElementById("nextMonth");
  if (minYM && maxYM) {
    prevBtn.disabled = ymToNum(currentYear, currentMonth) <= ymToNum(minYM.y, minYM.m);
    nextBtn.disabled = ymToNum(currentYear, currentMonth) >= ymToNum(maxYM.y, maxYM.m);
  }
}

function showEventModal(day, eventList) {
  const event = eventList[0];
  document.getElementById("modalDate").textContent = `${currentYear}年${currentMonth}月${day}日`;
  document.getElementById("modalTitle").textContent = event.name;
  document.getElementById("modalTime").textContent = event.time || "時間未定";
  const mapLink = document.getElementById("modalMap");
  if (event.lat && event.lng) {
    mapLink.href = `https://www.google.com/maps?q=${event.lat},${event.lng}`;
    mapLink.style.display = "block";
  } else {
    mapLink.style.display = "none";
  }
  document.getElementById("modal").classList.add("active");
}

document.getElementById("modal").addEventListener("click", e => {
  if (e.target.id === "modal" || e.target.id === "modalClose") {
    document.getElementById("modal").classList.remove("active");
  }
});

document.getElementById("prevMonth").addEventListener("click", () => {
  if (minYM && ymToNum(currentYear, currentMonth) <= ymToNum(minYM.y, minYM.m)) return;
  currentMonth--;
  if (currentMonth < 1) { currentMonth = 12; currentYear--; }
  const c = clampYM(currentYear, currentMonth);
  currentYear = c.y; currentMonth = c.m;
  renderCalendar();
});

document.getElementById("nextMonth").addEventListener("click", () => {
  if (maxYM && ymToNum(currentYear, currentMonth) >= ymToNum(maxYM.y, maxYM.m)) return;
  currentMonth++;
  if (currentMonth > 12) { currentMonth = 1; currentYear++; }
  const c = clampYM(currentYear, currentMonth);
  currentYear = c.y; currentMonth = c.m;
  renderCalendar();
});

// ===== マップ =====
function initMap() {
  const mapEl = document.getElementById("map");
  const list = document.getElementById("spotList");
  if (!mapEl || !list || mapEl.dataset.spotReady) return;
  mapEl.dataset.spotReady = "1";

  const make = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  };
  const coord = s => {
    if (!s || s.lat === "" || s.lng === "" || s.lat == null || s.lng == null) return null;
    const lat = Number(s.lat), lng = Number(s.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90
      && Math.abs(lng) <= 180 && (lat || lng) ? [lat, lng] : null;
  };
  const spots = (Array.isArray(window.spots) ? window.spots : []).filter(s => s && s.name);
  const card = make("div", "kanatake-spot-detail");
  const status = make("p", "kanatake-map-status");
  status.hidden = true;
  status.setAttribute("role", "status");
  card.setAttribute("aria-live", "polite");
  card.hidden = true;
  mapEl.after(status, card);
  const groups = new Map();
  const rows = [];
  let selected = -1;
  const iconUrl = ASSETS_BASE ? ASSETS_BASE + "/map-mascot.svg" : "map-mascot.svg";

  const markerIcon = active => {
    const size = active ? 48 : 44;
    const picture = make("img");
    picture.src = iconUrl;
    picture.alt = "";
    picture.draggable = false;
    const icon = L.divIcon({
      className: "kanatake-map-pin" + (active ? " is-selected" : ""),
      html: picture, iconSize: [size, size], iconAnchor: [size / 2, size / 2],
    });
    return icon;
  };

  function show(i, focusMap = false) {
    const s = spots[i];
    if (!s) return;
    selected = i;
    const pt = coord(s);
    const activeGroup = pt ? groups.get(pt.join(",")) : null;
    for (const group of groups.values()) {
      const active = group === activeGroup;
      if (group.marker && group.active !== active) {
        group.active = active;
        group.marker.setIcon(markerIcon(active)).setZIndexOffset(active ? 1000 : 0);
      }
    }
    rows.forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
    card.hidden = false;
    card.replaceChildren();
    const info = make("div", "kanatake-spot-info");
    const when = [s.date, s.time].filter(Boolean).join("　");
    if (when) info.append(make("p", "kanatake-spot-when", when));
    info.append(make("p", "kanatake-spot-name", s.name));
    card.append(info);
    if (pt) {
      const link = make("a", "kanatake-spot-directions", "Googleマップで開く");
      link.href = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(pt.join(","));
      link.target = "_blank";
      link.rel = "noopener";
      card.append(link);
    }
    if (focusMap && pt && mapInstance) mapInstance.setView(pt, 13, { animate: false });
  }

  list.closest(".spot-list-wrap")?.classList.add("kanatake-map-list-wrap");
  list.replaceChildren();
  spots.forEach((s, i) => {
    const li = make("li"), b = make("button", "kanatake-spot-list-btn");
    b.type = "button";
    // Put address and extra detail in the open panel, not the one-line list label.
    const name = s.name.replace(/\s*[（(]([^（）()]*)[）)]\s*$/, (suffix, note) =>
      /[市区町村].*[0-9０-９]/u.test(note) ? "" : suffix);
    b.setAttribute("aria-label", [s.name, s.date].filter(Boolean).join("、"));
    b.append(make("span", "spot-name", name));
    if (s.date) b.append(make("span", "badge", s.date));
    b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => show(i, true));
    rows.push(b);
    li.append(b);
    list.append(li);
    const pt = coord(s);
    if (!pt) return;
    const key = pt.join(",");
    if (!groups.has(key)) groups.set(key, { pt, ids: [], active: false, marker: null });
    groups.get(key).ids.push(i);
  });

  if (window.L) {
    const kanto = [[34.92, 138.55], [37.18, 141.10]];
    mapInstance = L.map(mapEl, { minZoom: 5, scrollWheelZoom: false, zoomSnap: .5 });
    const startArea = [[35.735, 139.72], [35.915, 139.94]];
    mapInstance.fitBounds(startArea, { padding: [18, 18], maxZoom: 11 });
    const overview = L.control({ position: "topright" });
    overview.onAdd = () => {
      const button = make("button", "kanatake-map-overview", "関東全体");
      button.type = "button";
      L.DomEvent.disableClickPropagation(button);
      button.addEventListener("click", () => mapInstance.fitBounds(kanto, { padding: [8, 8], maxZoom: 8 }));
      return button;
    };
    overview.addTo(mapInstance);
    let tilesOk = false;
    L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", {
      minZoom: 5, maxNativeZoom: 18, maxZoom: 18, className: "kanatake-basemap",
      attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">出典：地理院タイル</a>'
    }).on("tileload", () => { tilesOk = true; status.hidden = true; })
      .on("tileerror", () => {
        if (!tilesOk) {
          status.textContent = "地図を読み込めません。出店一覧から場所を確認できます。（MAP-01）";
          status.hidden = false;
        }
      }).addTo(mapInstance);
    for (const group of groups.values()) {
      group.marker = L.marker(group.pt, {
        icon: markerIcon(false),
        alt: spots[group.ids[0]].name,
        title: spots[group.ids[0]].name,
        keyboard: true,
        autoPanOnFocus: false,
      }).addTo(mapInstance).on("click", () => show(group.ids.includes(selected) ? selected : group.ids[0]));
    }
  } else {
    mapEl.hidden = true;
    status.textContent = "地図を読み込めません。出店一覧から場所を確認できます。（MAP-01）";
    status.hidden = false;
  }
  if (!spots.length) {
    card.textContent = "公開中の出店予定はありません。";
    card.hidden = false;
  }
}

// ===== 今日の出店場所を探す =====
function getTodaySpot() {
  const now = new Date();
  const month = now.getMonth() + 1;
  const day = now.getDate();

  if (Array.isArray(window.spots)) {
    for (const s of window.spots) {
      if (!s.lat || !s.lng) continue;
      const m = (s.date || "").match(/(\d+)\/(\d+)/);
      if (m && parseInt(m[1], 10) === month && parseInt(m[2], 10) === day) return s;
    }
  }

  if (window.spotsAllByYear) {
    const year = now.getFullYear();
    const arr = window.spotsAllByYear[year] || [];
    for (const s of arr) {
      if (!s.lat || !s.lng) continue;
      const m = (s.date || "").match(/(\d+)\/(\d+)/);
      if (m && parseInt(m[1], 10) === month && parseInt(m[2], 10) === day) return s;
    }
  }

  return null;
}

// ===== 初回クーポン =====
let welcomeSelectedChoice = null;

async function checkWelcomeCoupon() {
  const content = document.getElementById("welcome-coupon-content");
  const used = document.getElementById("welcome-coupon-used");
  try {
    const res = await fetch(`${API_BASE}/welcome-coupon/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: DEVICE_ID })
    });
    const data = await res.json();
    if (data.used) {
      content.style.display = "none";
      used.style.display = "block";
    } else {
      content.style.display = "block";
      used.style.display = "none";
    }
  } catch (e) {
    console.warn("welcome coupon check failed:", e);
    content.style.display = "block";
    used.style.display = "none";
  }
}

document.querySelectorAll("#welcome-choices .welcome-choice-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#welcome-choices .welcome-choice-btn").forEach(b => b.classList.remove("selected"));
    btn.classList.add("selected");
    welcomeSelectedChoice = btn.dataset.choice;
    document.getElementById("welcome-confirm-btn").style.display = "block";
    document.getElementById("choice-hint").style.display = "none";
  });
});

document.getElementById("welcome-confirm-btn").addEventListener("click", async () => {
  if (!welcomeSelectedChoice) return;
  if (!confirm(`⚠️ 1回限りです！\n\n「${welcomeSelectedChoice}」をもらいますか？\n\n店主の目の前で押してください。`)) return;

  try {
    const res = await fetch(`${API_BASE}/welcome-coupon`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: DEVICE_ID, choice: welcomeSelectedChoice })
    });
    const data = await res.json();
    if (data.ok) {
      document.getElementById("welcome-coupon-content").style.display = "none";
      document.getElementById("welcome-coupon-show").style.display = "block";
      document.getElementById("welcome-coupon-img").src = CHOICE_IMAGES[welcomeSelectedChoice] || "";
      document.getElementById("welcome-coupon-item").textContent = CHOICE_EMOJI[welcomeSelectedChoice] || welcomeSelectedChoice;
    } else if (data.error === "already used") {
      document.getElementById("welcome-coupon-content").style.display = "none";
      document.getElementById("welcome-coupon-used").style.display = "block";
    } else {
      alert("クーポンの取得を確認できませんでした。店主にご確認ください。（CPN-04）");
    }
  } catch (e) { alert("通信結果を確認できませんでした。クーポンの状態をご確認ください。（CPN-05）"); }
});

// ===== 誕生日クーポン =====
let birthdaySelectedChoice = null;

async function checkBirthdayCoupon() {
  try {
    const res = await fetch(`${API_BASE}/birthday-coupon/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: DEVICE_ID })
    });
    const data = await res.json();
    if (!data.registered || !data.is_birth_month) {
      document.getElementById("birthday-coupon-area").style.display = "none";
      return;
    }
    document.getElementById("birthday-coupon-area").style.display = "block";
    if (data.used_this_year) {
      document.getElementById("birthday-coupon-content").style.display = "none";
      document.getElementById("birthday-coupon-used").style.display = "block";
    }
  } catch (e) { console.warn("birthday coupon check failed:", e); }
}

document.querySelectorAll("#birthday-choices .birthday-choice-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#birthday-choices .birthday-choice-btn").forEach(b => b.classList.remove("selected"));
    btn.classList.add("selected");
    birthdaySelectedChoice = btn.dataset.choice;
    document.getElementById("birthday-confirm-btn").style.display = "block";
    document.getElementById("birthday-choice-hint").style.display = "none";
  });
});

document.getElementById("birthday-confirm-btn").addEventListener("click", async () => {
  if (!birthdaySelectedChoice) return;
  if (!confirm(`⚠️ 年1回限りです！\n\n「${birthdaySelectedChoice}」をもらいますか？\n\n店主の目の前で押してください。`)) return;

  try {
    const res = await fetch(`${API_BASE}/birthday-coupon`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: DEVICE_ID, choice: birthdaySelectedChoice })
    });
    const data = await res.json();
    if (data.ok) {
      document.getElementById("birthday-coupon-content").style.display = "none";
      document.getElementById("birthday-coupon-show").style.display = "block";
      document.getElementById("birthday-coupon-img").src = CHOICE_IMAGES[birthdaySelectedChoice] || "";
      document.getElementById("birthday-coupon-item").textContent = CHOICE_EMOJI[birthdaySelectedChoice] || birthdaySelectedChoice;
    } else if (data.error === "already used this year") {
      document.getElementById("birthday-coupon-content").style.display = "none";
      document.getElementById("birthday-coupon-used").style.display = "block";
    } else {
      alert("クーポンの取得を確認できませんでした。店主にご確認ください。（CPN-04）");
    }
  } catch (e) { alert("通信結果を確認できませんでした。クーポンの状態をご確認ください。（CPN-05）"); }
});

// ===== FiNANCiEクーポン（コード引換） =====
document.getElementById("coupon-code-btn").addEventListener("click", async () => {
  const code = document.getElementById("coupon-code-input").value.trim();
  const resultEl = document.getElementById("coupon-code-result");
  if (!code) { resultEl.className = "result-text error"; resultEl.textContent = "コードを入力してください"; return; }

  resultEl.className = "result-text loading";
  resultEl.textContent = "確認中…";

  try {
    const res = await fetch(`${API_BASE}/redeem-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: DEVICE_ID, code })
    });
    const data = await res.json();
    if (data.ok) {
      resultEl.className = "result-text success";
      resultEl.textContent = `🎉 「${data.name || data.prize}」を取得しました！`;
      document.getElementById("coupon-code-input").value = "";
      loadMyCoupons();
    } else {
      resultEl.className = "result-text error";
      const msgs = { "invalid code": "無効なコードです", "already used": "このコードは使用済みです" };
      resultEl.textContent = (Object.prototype.hasOwnProperty.call(msgs, data.error) ? msgs[data.error] : "クーポンコードを確認できませんでした。") + "（CPN-09）";
    }
  } catch (e) {
    resultEl.className = "result-text error";
    resultEl.textContent = "通信できませんでした。通信状態をご確認ください。（CPN-06）";
  }
});

// ===== 保有クーポン =====
// ===== 保有クーポン =====
async function loadMyCoupons() {
  const area = document.getElementById("my-coupons-area");
  const list = document.getElementById("my-coupons-list");
  if (!area || !list) return;
  try {
    const res = await fetch(`${API_BASE}/my-coupons?device_id=${encodeURIComponent(DEVICE_ID)}`);
    if (!res.ok) throw new Error("coupon HTTP " + res.status);
    const data = await res.json();
    if (!Array.isArray(data.coupons)) throw new Error("invalid coupons response");
    if (data.coupons.length === 0) {
      area.style.display = "none";
      return;
    }
    area.style.display = "block";
    list.innerHTML = data.coupons.map(function (c, index) {
      const used = !!c.used;
      return `<div class="my-coupon-card ${used ? "used" : ""}">
        ${c.image ? `<img class="my-coupon-img" src="${escapeHtml(c.image)}" alt="" onerror="this.style.display='none'">` : ""}
        <div class="my-coupon-info">
          <div class="my-coupon-name">${escapeHtml(c.name || "")}</div>
          <div class="my-coupon-prize">${escapeHtml(c.prize || "")}</div>
          <div class="my-coupon-status">${used
            ? `✅ 使用済み（${formatDate(c.used_at)}）`
            : `取得: ${formatDate(c.acquired_at)}`}</div>
          ${!used ? `<button class="btn btn-danger btn-sm" data-coupon-row="${index}">使用済みにする</button>` : ""}
        </div>
      </div>`;
    }).join("");
    // HTML内にコードを埋め込まない。IDごとに処理し、同コードの別保有行を巻き込まない。
    list.querySelectorAll("button[data-coupon-row]").forEach(function (button) {
      button.addEventListener("click", function () {
        const index = Number(button.dataset.couponRow);
        const item = data.coupons[index];
        if (item) useMyCoupon(item.code, item.id);
      });
    });
  } catch (e) {
    console.warn("loadMyCoupons failed:", e);
    area.style.display = "block";
    list.innerHTML = '<p class="result-text error">保有クーポンを確認できませんでした。通信状態をご確認ください。（CPN-13）</p>';
  }
}

let fiCouponUseBusy = false;
async function useMyCoupon(code, couponId) {
  if (fiCouponUseBusy) return;
  if (!confirm("⚠️ このクーポンを使用済みにしますか？\n店主の目の前で押してください。")) return;
  fiCouponUseBusy = true;
  try {
    const body = { device_id: DEVICE_ID, code: code };
    if (Number.isSafeInteger(couponId) && couponId > 0) body.coupon_id = couponId;
    const res = await fetch(`${API_BASE}/use-coupon`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      alert("✅ 使用済みにしました！");
    } else {
      alert("クーポンの使用状況をご確認ください。（CPN-08）");
    }
    await loadMyCoupons();
  } catch (e) {
    alert("通信結果を確認できませんでした。クーポン一覧を更新してご確認ください。（CPN-07）");
    await loadMyCoupons();
  } finally {
    fiCouponUseBusy = false;
  }
}

// ===== QRスキャン =====
// 枠の外や斜めのQRも拾いやすいよう、映像全体をQR専用に解析する。
// 受付・ポイントの判定は既存の processCheckin に任せる。
let html5QrCode = null;
let qrProcessing = false;
let qrStarting = false;
async function stopVisitQrScanner() {
  const reader=html5QrCode;
  html5QrCode=null;
  if(reader){try{await reader.stop();}catch{} try{await reader.clear();}catch{}}
}

document.addEventListener("kanatake:stopqr", stopVisitQrScanner);
document.getElementById("qr-start-btn").addEventListener("click", async () => {
  if (!window.KanatakePrivacy?.allowed()) return;
  if (qrProcessing || qrStarting || currentPage !== "qr" || (window.KanatakeVisit && !window.KanatakeVisit.qrAllowed())) return;
  const startBtn = document.getElementById("qr-start-btn");
  const resultEl = document.getElementById("qr-result");
  resultEl.className = "result-text";
  resultEl.textContent = "";
  qrStarting = true;
  startBtn.disabled = true;
  await window.KanatakeVisit?.prepareQr();

  let reader = null;
  try {
    if (currentPage !== "qr" || (window.KanatakeVisit && !window.KanatakeVisit.qrAllowed())) return;
    if (!window.Html5Qrcode) {
      throw new Error("QRスキャナーの読み込みに失敗しました");
    }

    if (html5QrCode) {
      const previousReader = html5QrCode;
      html5QrCode = null;
      try { await previousReader.stop(); } catch (_) {}
      try { await previousReader.clear(); } catch (_) {}
    }

    // QR以外のバーコードを解析しない。古い環境では形式指定なしで起動する。
    const supportedFormats = window.Html5QrcodeSupportedFormats;
    const decoderOptions = supportedFormats && supportedFormats.QR_CODE !== undefined
      ? { formatsToSupport: [supportedFormats.QR_CODE] }
      : undefined;
    reader = new Html5Qrcode("qr-reader", decoderOptions);
    html5QrCode = reader;

    await reader.start(
      { facingMode: "environment" },
      {
        fps: 12,
        aspectRatio: 4 / 3,
        disableFlip: true
        // qrboxを固定しない。映像全体が読み取り対象になる。
      },
      async (decodedText) => {
        // 同じQRが複数フレームで検出されても、受付は一度だけ処理する。
        if (qrProcessing || html5QrCode !== reader || currentPage !== "qr" || (window.KanatakeVisit && !window.KanatakeVisit.qrAllowed())) return;
        qrProcessing = true;
        try {
          await reader.stop();
        } catch (e) {
          console.warn("QR stop failed:", e);
        }
        if (html5QrCode === reader) html5QrCode = null;
        try {
          await processCheckin(decodedText);
        } catch (e) {
          console.error("QR check-in failed:", e);
          resultEl.className = "result-text error";
          resultEl.textContent = "来店受付処理を確認できませんでした。店舗にご確認ください。（VIS-01）";
        } finally {
          qrProcessing = false;
        }
      },
      () => {}
    );
    if (html5QrCode !== reader || currentPage !== "qr") { try { await reader.stop(); } catch {} try { await reader.clear(); } catch {} }
  } catch (e) {
    if (reader && html5QrCode === reader) {
      html5QrCode = null;
      try { await reader.stop(); } catch (_) {}
      try { await reader.clear(); } catch (_) {}
    }
    resultEl.className = "result-text error";
    resultEl.textContent = window.Html5Qrcode
      ? "カメラを起動できませんでした。カメラの許可を確認してください。（QR-01）"
      : "QR読み取りを開始できませんでした。アプリを再起動してください。（QR-02）";
    console.warn("QR scanner start failed:", e);
  } finally {
    qrStarting = false;
    startBtn.disabled = false;
  }
});

async function updatePendingCheckinDisplay() {
  const el = document.getElementById("qr-pending-status");
  const details = document.getElementById("qr-pending-details");
  if (!el || !window.KanatakeOfflineCheckin) return;
  try {
    const records = await window.KanatakeOfflineCheckin.pendingRecords();
    const pending = records.filter(function (item) { return item.status === "pending"; }).length;
    const rejected = records.filter(function (item) { return item.status === "rejected"; }).length;
    const reviewing = records.filter(function (item) { return item.status === "review"; }).length;
    el.textContent = pending || rejected || reviewing ?
      "未確定の来店記録: " + pending + "件" +
      (reviewing ? " ／ 店舗確認中: " + reviewing + "件" : "") +
      (rejected ? " ／ 確認が必要: " + rejected + "件" : "") : "";

    // 期限切れを含め、端末に残した受付の日時と理由を個別に確認できる。
    // QR本文・端末IDは画面に出さない。文字列はtextContentで安全に表示する。
    if (details) {
      details.replaceChildren();
      details.hidden = !(pending || rejected || reviewing);
      if (pending || rejected || reviewing) {
        const summary = document.createElement("summary");
        summary.textContent = "仮受付の記録を確認する（" + records.length + "件）";
        details.appendChild(summary);
        const list = document.createElement("ul");
        list.className = "qr-pending-list";
        records.forEach(function (item) {
          const li = document.createElement("li");
          const dt = new Date(item.scanned_at);
          const when = Number.isFinite(dt.getTime()) ?
            new Intl.DateTimeFormat("ja-JP", {
              timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit",
              day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false
            }).format(dt) : "日時不明";
          const status = item.status === "rejected" ? "確認が必要" : item.status === "review" ? "店舗確認中" : "仮受付";
          li.textContent = when + " ／ " + status +
            (item.status === "rejected" && item.error ? " ／ " + item.error + "（VIS-05）" : "");
          list.appendChild(li);
        });
        details.appendChild(list);
      }
    }
  } catch (_) {
    el.textContent = "仮受付の保存状態を確認できませんでした。（VIS-02）";
  }
}

async function retryPendingCheckins() {
  if (!window.KanatakePrivacy?.allowed()) return;
  if (!window.KanatakeOfflineCheckin || navigator.onLine === false) {
    await updatePendingCheckinDisplay();
    return;
  }
  try {
    const result = await window.KanatakeOfflineCheckin.flush();
    if (result.confirmed.length || result.already.length) {
      await loadPoints();
      if (currentPage === "qr") await loadCheckinHistory();
    }
  } catch (e) {
    console.warn("check-in retry failed:", e);
  }
  await updatePendingCheckinDisplay();
}

async function processCheckin(qrText, nfcPayload = null, afterStore = null) {
  if (!window.KanatakePrivacy?.allowed()) return;
  const resultEl = document.getElementById("qr-result");
  const checkin = window.KanatakeOfflineCheckin;
  if (!checkin) {
    resultEl.className = "result-text error";
    resultEl.textContent = "来店受付機能を読み込めませんでした。アプリを再起動してください。（VIS-03）";
    return;
  }
  resultEl.className = "result-text loading";
  resultEl.textContent = "来店記録を確認中…";

  // 出店情報は取得できた場合だけ使う。通信やGPSで受付を中断しない。
  const todaySpot = getTodaySpot();
  let queued;
  try {
    queued = await checkin.enqueue({
      device_id: DEVICE_ID,
      ...(nfcPayload || { qr_data: qrText }),
      spot_name: todaySpot ? todaySpot.name : ""
    });
  } catch (e) {
    resultEl.className = "result-text error";
    const known = ["仮受付の保存領域を利用できません","来店記録がありません","受付方法が不正です","QRコードの内容を読み取れませんでした","NFCタグを読み取れませんでした","端末IDを取得できませんでした","タグをもう一度読み取ってください","未確定の来店記録が多すぎます。通信回復後に再度お試しください"];
    const reason = known.includes(e?.message) ? e.message : "仮受付を保存できませんでした。店舗にご確認ください。";
    resultEl.textContent = reason + "（VIS-04）";
    return;
  }

  // Acknowledge only after the existing queue persisted the record (or its same-day duplicate).
  let acknowledged = true;
  if (afterStore) {
    try { await afterStore(); } catch (_) { acknowledged = false; }
  }
  // 先に永続保存してからサーバーに送る。通信切断でも記録を失わない。
  resultEl.className = "result-text loading";
  resultEl.textContent = "⏳ 来店記録を保存しました。ポイント確認中…";
  try {
    const summary = await checkin.flush();
    const id = queued.record.id;
    const confirmed = summary.confirmed.find(function (item) { return item.id === id; });
    const already = summary.already.find(function (item) { return item.id === id; });
    const rejected = summary.rejected.find(function (item) { return item.id === id; });
    const reviewing = summary.reviewing?.some(function (item) { return item.id === id; });
    if (confirmed) {
      resultEl.className = "result-text success";
      resultEl.textContent = "🎉 チェックイン成功！1ポイント付与されました。";
      await loadPoints();
      if (currentPage === "qr") await loadCheckinHistory();
    } else if (already) {
      resultEl.className = "result-text error";
      resultEl.textContent = "本日はすでにチェックイン済みです";
      await loadPoints();
    } else if (reviewing) {
      resultEl.className = "result-text";
      resultEl.textContent = "店舗で確認中です。ポイントはまだ加算されていません。";
    } else if (rejected) {
      resultEl.className = "result-text error";
      resultEl.textContent = "サーバーで受付できませんでした。仮受付の記録をご確認ください。（VIS-05）";
    } else {
      resultEl.className = "result-text success";
      resultEl.textContent = queued.duplicate ?
        "✅ 本日の来店は仮受付済みです。通信回復後にポイントを確認します。" :
        "✅ 来店を仮受付しました。通信回復後にポイントを確認します。\n※ まだポイントは加算されていません。";
    }
  } catch (e) {
    resultEl.className = "result-text success";
    resultEl.textContent = "✅ 来店を仮受付しました。通信回復後にポイントを確認します。\n※ まだポイントは加算されていません。";
    console.warn("check-in sync deferred:", e);
  }
  await updatePendingCheckinDisplay();
  return acknowledged;
}

// 通信回復時・アプリ復帰時・再起動時に未送信の来店記録を再送する。
window.addEventListener("online", retryPendingCheckins);
document.addEventListener("visibilitychange", function () {
  if (!document.hidden) retryPendingCheckins();
});
document.addEventListener("DOMContentLoaded", function () {
  if (!window.KanatakePrivacy?.allowed()) return;
  updatePendingCheckinDisplay();
  retryPendingCheckins();
});

// ===== 口コミ =====
document.getElementById("privacy-link").addEventListener("click", event => {
  const panel = document.getElementById("privacy-panel");
  if (typeof panel.showModal !== "function") return;
  panel.querySelector("iframe").src = event.currentTarget.href;
  panel.showModal();
  event.preventDefault();
});

async function loadReviews() {
  const el = document.getElementById("reviews-list");
  el.innerHTML = '<p class="loading-text">読み込み中…</p>';
  try {
    const res = await fetch(`${API_BASE}/reviews`);
    const data = await res.json();
    if (!data.reviews || data.reviews.length === 0) {
      el.innerHTML = '<p class="loading-text">まだ口コミはありません</p>';
      return;
    }
    el.innerHTML = data.reviews.map(r => `
      <div class="review-item">
        <span class="review-nickname">${escapeHtml(r.nickname)}</span>
        <div class="review-body">${escapeHtml(r.body)}</div>
        ${r.owner_reply ? `
          <div class="review-reply">
            <div class="review-reply-label">🍙 店主からの返信</div>
            ${escapeHtml(r.owner_reply)}
          </div>
        ` : ""}
      </div>
    `).join("");

  } catch (e) {
    el.innerHTML = '<p class="loading-text">読み込みに失敗しました。通信状態をご確認ください。（REV-03）</p>';
  }
}

document.getElementById("review-body").addEventListener("input", (e) => {
  document.getElementById("review-char-current").textContent = e.target.value.length;
});

document.getElementById("review-submit-btn").addEventListener("click", async () => {
  const nickname = document.getElementById("review-nickname").value.trim();
  const body = document.getElementById("review-body").value.trim();
  const resultEl = document.getElementById("review-result");

  if (!nickname) { resultEl.className = "result-text error"; resultEl.textContent = "ニックネームを入力してください"; return; }
  if (!body) { resultEl.className = "result-text error"; resultEl.textContent = "口コミを入力してください"; return; }

  resultEl.className = "result-text loading";
  resultEl.textContent = "投稿中…";

  try {
    const res = await fetch(`${API_BASE}/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: DEVICE_ID, nickname, body })
    });
    const data = await res.json();
    if (data.ok) {
      resultEl.className = "result-text success";
      resultEl.textContent = "✅ 投稿しました！店主の承認後に表示されます。";
      document.getElementById("review-nickname").value = "";
      document.getElementById("review-body").value = "";
      document.getElementById("review-char-current").textContent = "0";
    } else {
      resultEl.className = "result-text error";
      const msgs = { "review blocked": "この端末からの口コミ投稿は停止されています", "one review per day": "1日1件まで投稿できます" };
      resultEl.textContent = (Object.prototype.hasOwnProperty.call(msgs, data.error) ? msgs[data.error] : "口コミを投稿できませんでした。") + "（REV-01）";
    }
  } catch (e) {
    resultEl.className = "result-text error";
    resultEl.textContent = "通信できませんでした。通信状態をご確認ください。（REV-02）";
  }
});

// ===== 誕生月登録 =====
let birthMonthLocked = false;

async function loadBirthMonth() {
  try {
    const res = await fetch(`${API_BASE}/birthday-coupon/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: DEVICE_ID })
    });
    const data = await res.json();
    if (data.registered && data.birth_month) {
      birthMonthLocked = true;
      showBirthMonthLocked(data.birth_month);
    }
  } catch (e) {}
}

function showBirthMonthLocked(month) {
  const container = document.getElementById("birth-month-form");
  container.innerHTML = `
    <div class="birth-month-locked">
      <p class="birth-month-display">🎂 誕生月：<strong>${month}月</strong></p>
      <p class="birth-month-note">※ 誕生月は変更できません</p>
    </div>
  `;
}

document.getElementById("birth-month-btn").addEventListener("click", async () => {
  if (birthMonthLocked) return;
  const month = parseInt(document.getElementById("birth-month-select").value);
  const resultEl = document.getElementById("birth-month-result");
  if (!month) { resultEl.className = "result-text error"; resultEl.textContent = "月を選択してください"; return; }

  if (!confirm(`誕生月を「${month}月」で登録しますか？\n\n⚠️ 一度登録すると変更できません。`)) return;

  resultEl.className = "result-text loading";
  resultEl.textContent = "登録中…";

  try {
    const res = await fetch(`${API_BASE}/birthday`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: DEVICE_ID, birth_month: month })
    });
    const data = await res.json();
    if (data.ok) {
      resultEl.className = "result-text success";
      resultEl.textContent = `✅ ${month}月で登録しました！`;
      birthMonthLocked = true;
      showBirthMonthLocked(month);
      await checkBirthdayCoupon();
    } else {
      resultEl.className = "result-text error";
      if (data.error === "birth_month already set") {
        resultEl.textContent = "誕生月は変更できません。（BDAY-01）";
      } else {
        resultEl.textContent = "誕生月を登録できませんでした。（BDAY-01）";
      }
    }
  } catch (e) {
    resultEl.className = "result-text error";
    resultEl.textContent = "通信できませんでした。通信状態をご確認ください。（BDAY-02）";
  }
});

// ===== チェックイン履歴 =====
async function loadCheckinHistory() {
  const el = document.getElementById("checkin-history");
  try {
    const res = await fetch(`${API_BASE}/checkin-history`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: DEVICE_ID })
    });
    const data = await res.json();
    if (!data.history || data.history.length === 0) {
      el.innerHTML = '<p class="loading-text">まだ来店履歴はありません</p>';
      return;
    }
    el.innerHTML = data.history.map(h => `
      <div class="checkin-item">
        <span class="checkin-spot">${escapeHtml(h.spot_name || "出店場所")}</span>
        <span class="checkin-date">${formatDate(h.checked_in_at)}</span>
      </div>
    `).join("");
  } catch (e) {
    el.innerHTML = '<p class="loading-text">読み込みに失敗しました。通信状態をご確認ください。（VIS-06）</p>';
  }
}

// ===== シェア =====
document.getElementById("share-x-btn").addEventListener("click", () => {
  const text = "おにぎり屋かなたけのアプリ🍙\n出店スケジュールやクーポンがチェックできるよ！";
  window.open(`https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(SHARE_URL)}`, "_blank");
});

document.getElementById("share-line-btn").addEventListener("click", () => {
  const text = "おにぎり屋かなたけのアプリ🍙 " + SHARE_URL;
  window.open(`https://line.me/R/share?text=${encodeURIComponent(text)}`, "_blank");
});

// ===== キャッシュクリア =====
document.getElementById("cache-clear-btn").addEventListener("click", async () => {
  const resultEl = document.getElementById("cache-clear-result");
  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.unregister()));
    }
    resultEl.className = "result-text success";
    resultEl.textContent = "✅ キャッシュをクリアしました";
  } catch (e) {
    resultEl.className = "result-text error";
    resultEl.textContent = "キャッシュを削除できませんでした。（CACHE-01）";
  }
});

// ===== Web Push 登録（ブラウザ用・ON/OFF + placeMode方式） =====
async function doPushRegister() {
  if (!window.KanatakePrivacy?.allowed()) return;
  var statusEl = document.getElementById("pushStatus");
  statusEl.className = "result-text loading";
  statusEl.textContent = "⏳ 登録中…";

  try {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      statusEl.className = "result-text error";
      statusEl.textContent = "このブラウザはプッシュ通知に対応していません。（PUSH-01）";
      return;
    }

    var pushOnOff = (document.querySelector('input[name="pushOnOff"]:checked') || {}).value || "off";

    if (pushOnOff === "off") {
      var reg = await navigator.serviceWorker.ready;
      var existingSub = await reg.pushManager.getSubscription();
      if (existingSub) {
        await upsertSubscription(existingSub, null, ["off"]);
      }
      statusEl.className = "result-text success";
      statusEl.textContent = "✅ 通知をOFFにしました";
      return;
    }

    var reg = await navigator.serviceWorker.ready;
    var vapidKey = await getVapidPublicKey();
    if (!vapidKey) {
      statusEl.className = "result-text error";
      statusEl.textContent = "通知の準備に失敗しました。通信状態を確認してください。（PUSH-02）";
      return;
    }

    var sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: b64ToUint8Array(vapidKey)
    });

    var hour = document.querySelector('input[name="notifyHour"]:checked');
    var hourVal = hour ? parseInt(hour.value) : 21;

    var placeMode = (document.querySelector('input[name="placeMode"]:checked') || {}).value || "all";
    var places;
    if (placeMode === "all") {
      places = [];
    } else {
      places = [...document.querySelectorAll(".placeChk:checked")].map(function(x) { return x.value; });
      if (places.length === 0) {
        statusEl.className = "result-text error";
        statusEl.textContent = "❌ 通知する場所を1つ以上選んでください";
        return;
      }
    }

    await upsertSubscription(sub, hourVal, places);

    statusEl.className = "result-text success";
    statusEl.textContent = "✅ 通知設定を保存しました！";
  } catch (e) {
    console.warn("push register error:", e);
    statusEl.className = "result-text error";
    statusEl.textContent = "通知を登録できませんでした。通知の許可や通信状態をご確認ください。（PUSH-03）";
  }
}

// ===== Push ユーティリティ =====
function b64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

async function getVapidPublicKey() {
  try {
    const res = await fetch(`${PUSH_API_BASE}/vapid`);
    const data = await res.json();
    return data.publicKey || null;
  } catch (e) { return null; }
}

async function upsertSubscription(sub, hour, places) {
  await fetch(`${PUSH_API_BASE}/subs/upsert`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      device_id: DEVICE_ID,
      subscription: sub.toJSON(),
      hour: hour,
      places: places
    })
  });
}

async function registerSW() {
  if ("serviceWorker" in navigator) {
    await navigator.serviceWorker.register("sw.js");
  }

  var pushBtn = document.getElementById("pushBtn");
  if (pushBtn && !isNativeApp()) {
    pushBtn.addEventListener("click", doPushRegister);
  }
}

// ===== ユーティリティ =====
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str || "";
  return d.innerHTML;
}

function formatDate(str) {
  if (!str) return "";
  try {
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(str) ? str.replace(" ", "T") + "Z" : str;
    const d = new Date(normalized);
    return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat("ja-JP", {timeZone:"Asia/Tokyo",year:"numeric",month:"numeric",day:"numeric"}).format(d) : str;
  } catch (e) { return str; }
}

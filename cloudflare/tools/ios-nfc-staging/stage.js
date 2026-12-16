// Only the shared NFC reader and offline queue are loaded, not the production app or admin UI.
(async () => {
  'use strict';
  const api = '__STAGE_API__';
  const $ = id => document.getElementById(id);
  const message = text => { $('status').textContent = text; };
  const paths = new Set(['/devices','/points','/checkin-policy','/checkin-v2']);
  const request = window.fetch.bind(window);
  window.fetch = (raw, init) => {
    const url = new URL(raw);
    if (url.origin !== api || url.username || url.password || url.search || url.hash ||
        !paths.has(url.pathname) || init?.method !== 'POST')
      return Promise.reject(Error('Staging only'));
    return request(url, {...init, redirect:'error', credentials:'omit', referrerPolicy:'no-referrer'});
  };
  const visit = window.KanatakeVisit, queue = window.KanatakeOfflineCheckin;
  const prefs = window.Capacitor?.Plugins?.Preferences;
  const key = 'kanatake_stage_device_v1';
  const saved = (await prefs?.get({key}))?.value || localStorage.getItem(key);
  const id = saved || 'stage-' + crypto.randomUUID();
  if (!/^stage-[0-9a-f-]{36}$/.test(id)) throw Error('Invalid test device');
  localStorage.setItem(key, id);
  await prefs?.set({key, value:id});
  async function post(path) {
    const response = await fetch(api + path, { method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({device_id:id}), signal:AbortSignal.timeout(8000) });
    if (!response.ok) throw Error('Stage offline');
    return response.json();
  }
  async function count() {
    const records = await queue.pendingRecords();
    const total = status => records.filter(r => r.status === status).length;
    $('pending').textContent = '未送信 ' + total('pending') + '件 ／ 確認中 ' + total('review') + '件 ／ 対象外 ' + total('rejected') + '件';
  }
  async function sync(scan) {
    try {
      if (scan) {
        if (scan.nfc_source !== 'ios_reader') return;
        await queue.enqueue({...scan, device_id:id});
        message('テスト受付を保存しました');
      }
      await count();
      if (!navigator.onLine) throw Error('Offline');
      if (!(await post('/devices')).ok) throw Error('Registration failed');
      await visit.refresh();
      const result = await queue.flush();
      await count();
      const data = await post('/points');
      if (!Number.isSafeInteger(data.current_points)) throw Error('Unexpected balance');
      $('points').textContent = data.current_points;
      message(result.confirmed.length ? 'テスト受付が完了しました' :
        result.already.length ? '本日はすでに受付済みです' :
        result.reviewing.length ? '店舗での確認待ちです' :
        result.rejected.length ? 'このタグはテスト受付の対象外です' :
        result.pending ? '未送信です。再接続して確認してください' :
        $('nfc-visit-panel').hidden ? 'NFC対応の検証版iPhoneアプリで接続を確認してください' :
        '検証環境に接続しました');
    } catch {
      message('テスト受付を確認できません。未送信の件数を確認し、再接続してください');
    }
  }
  // Only one flush at a time, including when a new scan arrives during reconnect.
  let next = Promise.resolve();
  const run = scan => (next = next.then(() => sync(scan)));
  await visit.init(id, run);
  visit.enter();
  $('sync').addEventListener('click', () => run());
  window.addEventListener('online', () => run());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) run(); });
  await run();
})().catch(() => {
  document.getElementById('status').textContent = '検証アプリを初期化できませんでした';
});

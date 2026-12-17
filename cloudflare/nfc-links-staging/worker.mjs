// Public association and store guidance for the isolated staging Worker only.
// Neither route reads database bindings, stores NFC data, or grants points.
export const HOST = 'kanatake-nfc-links-staging.la-kofu.workers.dev';
export const AASA_PATH = '/.well-known/apple-app-site-association';
export const LANDING_PATH = '/kanatae-app/nfc/staging/';
const association = {
  "applinks": {
    "details": [
      {
        "appIDs": [
          "749U79F98B.com.kanatake.app.nfcstaging"
        ],
        "components": [
          {
            "/": "/kanatae-app/nfc/staging/"
          }
        ]
      }
    ]
  }
};
const landing = "<!doctype html>\n<html lang=\"ja\">\n<head>\n  <meta charset=\"utf-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  <meta name=\"referrer\" content=\"no-referrer\">\n  <meta name=\"robots\" content=\"noindex\">\n  <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'sha256-zFSPjXWrq/l04tHT7z/goP9IrygDe2Ykn/B5bry6u3A='; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">\n  <script>\n  (() => {\n    // Never parse or forward the tag fragment. It is not proof of a tap.\n    try { history.replaceState(null, \"\", location.pathname); } catch {}\n    if (window.top !== window.self) return;\n    const ua = navigator.userAgent;\n    const android = /Android/i.test(ua);\n    const ios = /iPhone|iPad|iPod/i.test(ua) ||\n      (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);\n    // Staging never links into the production app or a not-yet-published home route.\n    if (android) {\n      location.replace(\"https://play.google.com/store/apps/details?id=com.kanatake.app#\");\n    } else if (ios) {\n      location.replace(\"https://apps.apple.com/jp/app/id6760612778#\");\n    }\n  })();\n  </script>\n  <title>来店ポイント | おにぎり屋かなたけ</title>\n  <style>\n    :root { color-scheme: light; font-family: system-ui, sans-serif; color: #25211d; background: #faf7ef; }\n    body { margin: 0; }\n    main { max-width: 30rem; margin: 0 auto; padding: 3rem 1.25rem; line-height: 1.65; }\n    h1 { margin: .35rem 0 1rem; font-size: 2rem; line-height: 1.2; }\n    p { margin: 0 0 1rem; }\n    nav { display: grid; gap: .75rem; margin: 1.5rem 0; }\n    a { display: block; padding: .75rem 1rem; text-align: center; font-weight: 650; color: #173928; border: 1px solid currentColor; border-radius: .5rem; }\n    a:focus-visible { outline: .2rem solid #173928; outline-offset: .2rem; }\n  </style>\n</head>\n<body>\n  <main>\n    <p>おにぎり屋かなたけ</p>\n    <h1>来店ポイント</h1>\n    <p>ストアが開かないときは、下からお使いの端末を選んでください。</p>\n    <nav aria-label=\"アプリの入手先\">\n      <a href=\"https://apps.apple.com/jp/app/id6760612778#\" rel=\"noopener noreferrer\">iPhone：App Store</a>\n      <a href=\"https://play.google.com/store/apps/details?id=com.kanatake.app#\" rel=\"noopener noreferrer\">Android：Google Play</a>\n    </nav>\n    <p>検証用タグです。ストアで配信中のアプリでは、このタグのポイントは付きません。</p>\n  </main>\n</body>\n</html>\n";

export function stagingNfcLinks(request, url) {
  if (url.hostname !== HOST || url.port || url.protocol !== 'https:') return null;
  const aasa = url.pathname === AASA_PATH;
  if (!aasa && url.pathname !== LANDING_PATH) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return new Response(null, {status:405, headers:{Allow:'GET, HEAD','Cache-Control':'no-store'}});
  return new Response(request.method === 'HEAD' ? null : aasa ? JSON.stringify(association) : landing, {
    status:200,
    headers:{
      'Content-Type':aasa?'application/json':'text/html; charset=utf-8',
      'Cache-Control':'no-store',
      'Referrer-Policy':'no-referrer',
      'X-Content-Type-Options':'nosniff',
      'X-Robots-Tag':'noindex',
    },
  });
}

export default {
  fetch(request) {
    return stagingNfcLinks(request, new URL(request.url)) ??
      new Response(null, {status:404, headers:{'Cache-Control':'no-store'}});
  }
};

# NFC検証専用の静的ホスト（本番・来店ポイントAPIとは分離）

この Worker は `kanatake-nfc-links-staging.la-kofu.workers.dev` の `/.well-known/apple-app-site-association` と `/kanatae-app/nfc/staging/` だけに応答します。DB・変数・Secret・バインディング・Worker Logsは使いません。既存の検証APIやお客様の本番Workerには反映しないでください。配信前には無料プラン、Cloudflareアカウント、Worker新規名、フルコードと観測設定を確認します。

iOSの `dot/nfc-ios-background-isolated-link` では同じ検証用Bundle IDと署名参照を保ち、NFC通知の関連付けホストのみをこちらへ切り替えます。受付APIは既存の `kanatake-nfc-staging.la-kofu.workers.dev` のままです。手動読取りの既存テストタグにも対応。オリジンの正規URLが200/no redirect/期待JSONになった後だけ Apple CDN を確認し、公開・ストアアップロード・タグ書込みは分けて判断します。

## ダッシュボードから静的ファイルだけを入れる場合
`public/` の4ファイルをパスを保ってZIPの直下に入れます。そのラッパーディレクトリや他のソースを公開しません。 `_headers` で拡張子のないAASAのMIMEを指定し、ランディングHTMLを同名のパスで提供します。`404.html` は他のパスへのSPAフォールバックを防ぎます。静的方式を使う場合はWorkerコードを入れません。アップロード前にドットディレクトリが含まれること、配信直後に正規URLが200/no redirectと期待JSONを返すことを確認します。

# かなたけ NFC 検証専用 iOS プロジェクト

本番の来店ポイント・通知・クーポンを使わずに、実際の CoreNFC プラグイン、NFC 解析、オフライン再送をテストするための最小アプリです。通常アプリ全体やバックグラウンド起動を検証するものではありません。

## 生成とローカル検証

前提：Node 24、npm、テストには Playwright と Chromium。下の URL は既存アカウントから想定した接続先であり、デプロイ済みという意味ではありません。実機利用の前に Cloudflare のアカウント、検証専用 Worker 名と D1 のバインドを照合してください。別ホストなら安易に制限を緩めず、生成・検証の両スクリプトで固定先を見直します。

```sh
# 作業ブランチのリポジトリ直下から。出力先は必ず別ディレクトリ
set -eu
OUT="$(mktemp -d)/nfc-app"
node cloudflare/tools/prepare-nfc-ios-staging.mjs "$OUT" \
  https://kanatake-nfc-staging.la-kofu.workers.dev com.kanatake.app.nfcstaging
(cd "$OUT" && npm install --ignore-scripts --no-fund --no-audit && ./node_modules/.bin/cap sync ios)
node cloudflare/tools/verify-nfc-ios-staging.mjs "$OUT"
```

- Bundle ID は仮の例です。登録済み・署名可能という意味ではありません。別の検証用 ID（許可形式は `com.kanatake.app.nfcstaging` またはその末尾に `.suffix` を追加）を使い、実機では NFC Tag Reading を利用できる開発用署名を別途確認します。通常版のプロファイルは使いません。
- `verify` は生成済みのネイティブ設定と Web ファイルを検査します。iOS の読み取りイベントは模擬し、通信は Playwright で遮断してローカルの検証 Worker と使い捨て SQLite に接続します。通過しても実機での読み取り、Cloudflare、Apple の署名を保証しません。
- macOS で署名なしのコンパイル確認をする場合は、**出力先だけ**で以下を実行します。プロジェクト直下にある配布ワークフローは使いません。
```sh
(cd "$OUT/ios/App" && xcodebuild -project App.xcodeproj -scheme App \
  -configuration Debug -destination 'generic/platform=iOS' \
  CODE_SIGNING_ALLOWED=NO build)
```

## 実機テスト

検証用アプリ「かなたけ検証」に検証専用のタグだけをかざします。初回はオンラインで接続を確認し、オフラインで受付、再起動、再接続後に初回 1 pt、同日再受付で残高が変わらないことを確認します。検証データは別の Bundle ID と保存キーを使います。実際のユーザー ID や本番用のタグ・鍵を持ち込まないでください。テスト終了後もタグをロックしないでください。

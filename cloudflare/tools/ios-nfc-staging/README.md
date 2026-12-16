# かなたけ NFC 検証専用 iOS プロジェクト

本番の来店ポイント・通知・クーポンを使わずに、実際の CoreNFC プラグイン、NFC 解析、オフライン再送をテストするための最小アプリです。通常アプリ全体やバックグラウンド起動を検証するものではありません。

## 生成とローカル検証

前提：Node 24、npm、テストには Playwright と Chromium。検証Workerは `kanatake-nfc-staging.la-kofu.workers.dev`、本番APIとは別です。実機利用の前に Cloudflare のアカウント、検証専用 Worker 名と D1 のバインドを照合してください。別ホストなら安易に制限を緩めず、生成・検証の両スクリプトで固定先を見直します。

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

## CodemagicでiPhone 1台だけ試す

1. 署名不要のコンパイルが先。Codemagicの「Start new build」でブランチ `dot/nfc-ios-reader` と **NFC iPhone staging - compile only (unsigned)** を明示して手動起動します。この設定だけでは起動しません。Mac実行枠・料金を確認してから起動してください。成果物はコンパイルログだけです。通常版のワークフローを選ばないでください。
2. コンパイルが成功したら、Apple Developerに検証用の明示的なアプリID `com.kanatake.app.nfcstaging` を登録し、NFC Tag Readingを有効にします。通常版のApp IDは変更しません。試すiPhoneを1台だけ含むAd Hocプロビジョニングプロファイルを、CodemagicのCode Signing Identitiesに参照名 `kanatake_nfc_stage_one_iphone` で登録します。証明書はこのプロファイルの作成時に選んだ、登録済みの同じApple Distribution証明書を参照名 `distribution_cert` で使い、新規発行・再アップロードは不要です。プロファイル一覧のCertificate欄に緑のチェックが付くことを確認してください。Codemagicの変数グループ `kanatake_nfc_staging_signing` には `NFC_TEST_IPHONE_UDID` をSecretとして登録。端末ID、証明書、パスワードや秘密鍵をチャット・GitHubに送らないでください。
3. 同じブランチで **NFC iPhone staging - private 1-device Ad Hoc IPA** を手動選択し、対象を確認したら入力の確認欄をONにします。別Bundle ID・正しい端末1台・有効期限・NFC権限を検査してから、署名と書き出しを行います。CodemagicのArtifactsから本人だけがインストールします。公開ダッシュボードへの掲載、App Store Connect/TestFlightへのアップロードは行いません。

[AppleのAd Hoc手順](https://developer.apple.com/help/account/provisioning-profiles/create-an-ad-hoc-provisioning-profile) / [CodemagicでのiPhone登録](https://docs.codemagic.io/yaml-testing/ios-provisioning/) / [署名設定](https://docs.codemagic.io/yaml-code-signing/signing-ios/)

## タグの現物確認と片付け

- 検証アプリのインストール・起動確認ができてから、停止中の検証タグの鍵を**再発行**します。画面やスクリーンショットに映った古い鍵は使わず、新しい鍵の全文もスクリーンショット・チャット・ログへ残しません。NDEFはURLレコード1件。鍵とUID/カウンターのMirrorが重ならないよう、既存のサンプルURL用Mirror位置は使い回さず、書込み後に実際のRead結果で照合し、それから検証タグを有効にします。ロックは不要です。
- 基本の動作は「2回目のポイントが増えない」ことまで確認します。オンライン1回目とオフライン再送は、同じiPhoneでは別のJST日付に分けます。初回オンライン接続でNFC可を確認し、日付変更をせず、Wi-Fiとモバイル通信を切って読取り→アプリを開き直す→再接続して1pt→同日再読取りで残高変化なし。停止後は未登録・停止中の検証タグで付与されないことを確認します。実店舗の端末・ポイントは使いません。
- Androidは、検証HTTPSのChromeを先に試し、次に別パッケージのTWAで検証します。本番配布、NFCのバックグラウンド起動やアプリ未導入時の案内は別の承認・検証対象です。作業を止める場合は検証タグを停止、鍵が表示された場合は再発行して無効化し、検証アプリのみ削除できます。本番QR・本番D1は戻す操作も不要です。

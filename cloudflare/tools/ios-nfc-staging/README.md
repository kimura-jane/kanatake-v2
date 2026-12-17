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

## 既存アプリ枠の内部TestFlight（予備iPhoneのみ）

この方法はAd Hocを使わず、端末UDIDも使いません。App Store Connectの既存枠を使うため、同じ端末のApp Store版はTestFlight版に置き換わります。普段使うiPhoneや、来店記録・未送信データが残っているiPhoneには入れないでください。表示名は「かなたけNFC検証」。WebViewのスキーム、Preferencesグループ、端末IDを分離し、専用Workerにしか通信せず、本番の通知・クーポン・ポイント・QRコード受付を含みません。

- 本番 `ios-workflow` には触れず、`dot/nfc-ios-testflight` → **NFC staging - TestFlight Internal Only** のみ使用。自動起動する設定はありません。
- 署名は `com.kanatake.app` の有効なApp Store配布プロファイルで、NFC Tag Reading (`TAG`) を含むものをCode Signing Identities参照 `kanatake_nfc_testflight_appstore` で指定。既存プロファイルにNFCがなければ、既存リリースへの影響を確認・承認するまではApp ID設定を変えないでください。Ad Hoc用プロファイルは使えません。Apple Distribution証明書は既存の `distribution_cert` です。
- 検証専用変数グループ `kanatake_nfc_internal_testflight` の `NFC_TESTFLIGHT_VERSION` を現在公開中より新しい検証対象バージョン（例 `1.4.2`、実際のApp Store Connectを確認）、`NFC_TESTFLIGHT_APPROVED` を承認時のみ `true` に設定。App Store Connectの既存内部グループで自動配信がOFF、またはアクセスが本人のみに限定と確認した場合のみ `NFC_TESTFLIGHT_AUTO_GROUPS_CHECKED=true` を設定します。グループ設定はこのworkflowでは変更しません。入力が揃って本人が専用workflowを手動起動したときだけ、既存枠へAppleの `TestFlight Internal Only` 形式をアップロードします。通常版への提出・審査・配布やグループへの自動追加はしません。
- App Store Connectで「Internal」を確認し、自動配布をOFFにした本人だけの内部グループへそのビルドを追加します。公開リンクや外部グループには追加しないでください。端末に入ってからテストタグの鍵を再発行し、検証用に実機確認します。

## 別アプリ枠の内部TestFlight（本番版と並べて使う）

今回はこの手順のみ。iPhoneのUDID登録・Ad Hoc・本番App IDの変更は不要です。検証アプリ「かなたけNFC検証」は通常版とは別のBundle ID、別のアプリ領域、別のPreferencesグループを使います。

1. App Store Connectで新規iOSアプリを作成。名前の例「かなたけNFC検証」、プライマリ言語「日本語」、既存の検証Bundle ID `com.kanatake.app.nfcstaging`、SKU例 `kanatake-nfc-staging-ios`。本番のApp Store掲載情報には触れません。初回の専用バージョンは `1.0.0`、Appleのアプリ番号とビルド番号は専用Bundle IDから読み取ります。
2. Apple Developer → Profilesの Distribution から **App Store Connect** を選び、検証用App IDと既存のApple Distribution証明書を選択します。NFC Tag Reading (`TAG`) が有効であることを確認し、CodemagicのCode Signing Identitiesに新しいプロファイルを `kanatake_nfc_staging_testflight_appstore` で登録。Ad Hocプロファイルを置き換えず、証明書は既存の `distribution_cert` を再使用します。秘密鍵・証明書の中身・APIキーをチャットに渡さないでください。
3. 専用アプリのTestFlight内に自動配布する内部グループがないことを確認。グループを作るなら自動配布をOFFにして本人だけにします。そこでCodemagicの変数グループ `kanatake_nfc_staging_testflight` に `NFC_STAGE_TESTFLIGHT_AUTO_GROUPS_CHECKED=true` と、アップロードを実施すると決めたときだけ `NFC_STAGE_TESTFLIGHT_APPROVED=true`。既存のCodemagic連携に新規アプリへのアクセスがない場合は、連携権限を確認します。
4. `dot/nfc-ios-staging-testflight` → **NFC pilot app - TestFlight Internal Only** を明示して手動起動。署名、ストア枠、検証専用Worker、Appleの内部限定エクスポート設定を確認してからアップロードします。通常版、外部テスト、公開リンク、公開審査には送りません。
5. App Store Connectで Internal 表示を確認後、本人のみの内部グループへビルドを手動で追加。対象iPhoneに「かなたけNFC検証」が通常版とは別に入ることを確認し、その後に上記の「タグの現物確認と片付け」へ進みます。

[アプリ枠の新規登録](https://developer.apple.com/jp/help/app-store-connect/create-an-app-record/add-a-new-app/) / [App Store Connectプロファイル](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/) / [内部テスターの追加](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/)

### 検証iPhoneで読み取りが止まる場合

- 「タグを読み取りました」は物理読み取りの結果で、「このタグはテスト受付の対象外です」はサーバーの結果です。停止中のタグで前者のあとに後者が出て0ptなら、読取りと停止判定は正常です。物理読取りの調査中はタグを有効にしたり書き直したりしません。
- NFCのシートが閉じたら、「タグを読み取る」の下のコードだけを報告します。例：`NFC06` は接続、`NFC07` はNDEF読取り、`NFC08` はURIレコード、`NFC09` はリンク先、`NFC10` はフラグメントの書式、`NFC11` はUID不一致。タグのURL・鍵・UIDは報告に含めません。
- この読み取りはアプリを開いてボタンから行います。SafariのURL表示は別経路で、その404だけではアプリ内の読取り失敗を示しません。

## Universal Link / NFC通知だけの追加検証（別ブランチ）

- iPhone XS以降の対応端末は、タグをかざしたあと **iOSが出した通知をタップ** する必要があります。アプリが開いている場合も無操作では加算されません。通知が出ないとき用に従来の読取ボタンを残します。
- `dot/nfc-ios-background-worker-link` の **NFC background pilot - TestFlight Internal Only** のみ。検証用App IDに Associated Domains と NFC Tag Reading の両方があるApp Store Connectプロファイルを、新規の参照名 `kanatake_nfc_staging_testflight_links` で登録します。本番App IDは変更しません。専用グループの `NFC_STAGE_LINKS_APPROVED=true` と従来の自動配布確認が揃うまで配布できません。
- 共有ドメインの `/.well-known/apple-app-site-association` に、`staging-apple-app-site-association.json` の正確なパス/アプリ1件を追加する方式です。サイトの既存項目があれば消さず、HTTPS・200・JSON・リダイレクトなしを確認します。このJSONは控えで、ここから公開されません。タグも既存のものをそのまま書き換えず、実機用検証タグを別途確認してから `/kanatae-app/nfc/staging/` を使います。
- URLをブラウザやメッセージから開くテストは、アプリが開いても受付も加算もしないこと。物理タグからiOSのNFC通知が来た場合のみ、停止中タグで0pt→有効な別検証で1pt→同日重複なしを、アプリ終了時・起動中・通信なしで確認します。NFC通知には独立したハードウェアUIDがなく、通常のリンクは拒否できますが、NTAG21xの物理的な真正性を証明しません。署名後の実機確認と本番の既存ポイント維持テストは別です。

[Appleの背景NFC](https://developer.apple.com/documentation/CoreNFC/adding-support-for-background-tag-reading) / [Associated Domains](https://developer.apple.com/documentation/Xcode/supporting-associated-domains)

### 検証Worker AASA 代替（このブランチだけ、未配置）

- `dot/nfc-ios-background-worker-link` は、GitHub Pagesの検証用経路を置き換えない代替です。同じ検証用App ID・署名参照・内部配布フラグを使い、アプリに関連付けるホストを `kanatake-nfc-staging.la-kofu.workers.dev` に限定します。既存の手動読取り用のGitHubタグも読めますが、手動読取りと背景通知を混同しません。App Store版・Androidは対象外です。
- `node cloudflare/tools/prepare-nfc-staging.mjs <new-output-dir> <existing-staging-D1-uuid> --worker-links` はローカル生成だけです。現在配信中の検証Workerのソース/構成と差分を照合してから、既存の Worker に静的2ルートだけ追加するか判断します。DB・環境変数・Secret・管理画面・API・ステージ用のマーカーを置き換えたり、初期化SQLを再実行したりしません。本番Worker、既存サイト、タグ、Codemagicビルドはこのパッチで変更されません。
- 既存の検証Workerだけの配信を明示的に決めた場合は、最初に `https://kanatake-nfc-staging.la-kofu.workers.dev/.well-known/apple-app-site-association` が 200 / application/json / リダイレクトなし / 検証アプリとパスだけを返すこと、既存ポリシー・管理入口とD1を維持したことを確認します。Apple CDN の `https://app-site-association.cdn-apple.com/a/v1/kanatake-nfc-staging.la-kofu.workers.dev` はオリジンの200後に照合します。タグを書き換えるのは検証用アプリが署名・配布できてからです。本番用タグは対象外です。

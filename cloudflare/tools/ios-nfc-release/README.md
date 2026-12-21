# かなたけ iOS・1ビルドで内部確認から審査へ

この候補はビルド・署名・アップロード未実施。検証版のApp IDは使わない。配布版と同じApp ID・データ保存領域で一度だけビルドし、内部TestFlightの確認を通過した**同じバージョン・ビルド番号**をApp Store審査で選択する。通常のApp Store Connect exportであり、TestFlight Internal Only exportではない。

## 初回のみ、着手前に確かめること

- 本番 App Store Connect のiOSアプリ枠を使い、同枠で新規の提出準備中バージョンを作成・確認。日本のストアで公開中の実際の版より増分、版番号は推測しない。招待先は本番アプリの自分だけの内部グループ。既存の全グループ（内部/外部）の自動配布や別のアップロード自動処理も確認し、意図しない配布の余地をなくす。
- Apple Developerで本番 App IDだけに **NFC Tag Reading** と **Associated Domains** を追加し、既存 **Push Notifications** は維持。App IDの変更で既存プロファイルは無効になるため、既存Apple Distribution証明書を選んだ本番用のApp Store Connectプロファイルを一枚更新。証明書・APIキー・アプリ枠の再作成や端末登録は不要。既配布アプリを削除しない。
- 本番の署名済みバイナリ、またはAppleで確認した本番プロファイルの application-identifier でApp IDの接頭辞を照合し、Team IDとは区別。Codemagicには新しいプロファイルを参照名 kanatake_nfc_production_appstore で登録し、既存の証明書参照 distribution_cert と既存連携 Codemagic を使う。実際の参照名・権限・署名・App Store Connectの版枠は未確認。
- GitHub PagesのルートAASA、Apple CDN、来店入口が正規URLでHTTP 200。Apple CDNの Apple-From は同じホストのルートAASAか標準 .well-known パスのみ。後者なら標準パスも直接確認。AASAとApple CDNの両方で、署名と同じ本番App ID・完全一致パスに加え、既存の検証用App ID・検証パスを照合。Apple CDNが古いファイルを返す場合は止める。エンコードした別URL・キャッシュ迂回・リダイレクト・Worker検証用ドメインは代用不可。
- NFCの一般受付はサーバー側で停止したまま。QRは1/31 JST終了まで継続。候補Workerには12/27 11:00 JST（02:00 UTC）を下限とする時刻ゲートがある。一般受付開始には候補Workerの別承認と配備、稼働中タグの準備、サーバー側の許可が必要。ストア承認・配信時刻とは独立。

## 初回の署名済みビルドを作る前に

このパッチと本番iOS候補パッチを検証済みベース feature/nfc-qr-admin の 73ef98e772e58dccb51d7d1790af2bf91247e0ae に適用。隔離候補は dot/nfc-ios-release-candidate。本番・プレビューの自動公開や外部送信に関わる処理を確認し、公開先への反映は別途許可された後のみ。元の ios-workflow は選ばない。

Codemagicの変数グループ kanatake_nfc_production_candidate の項目（いずれもパスワードではない）：

| 項目 | 値 |
|---|---|
| NFC_PROD_APPROVED_COMMIT | テスト済みかつ承認済みの候補の完全なコミットSHA |
| NFC_PROD_APP_ID_PREFIX | 照合した本番の application-identifier の先頭10文字 |
| NFC_PROD_RELEASE_VERSION | 実際に App Store Connect で提出準備中の版、x.y.z |
| NFC_PROD_GROUPS_CHECKED | アップロード時に他のテスターへ自動配布されないことを確認後 true |
| NFC_PROD_ACTION | 今回のApp Store Connectへのアップロード承認後 upload-to-app-store-connect-only |

これらを確認した後に限り **Kanatake NFC - production candidate (upload only)** を候補ブランチから手動で一度だけ実行。署名・提出先・版・AASAが違えば止まる。ビルド番号は App Store Connect のiOS全版の最高番号＋1。公開中の版だけの番号からは決めない。出力直前にも最高番号・版枠を再確認するが、その直後の他ワークフロー同時アップロードまでは排他できないので並行ビルド禁止。IPAを作るだけのスクリプトと、App Store Connectへアップロードだけを行うCodemagicの連携は別の段階。ベータ審査、App Store審査、公開はいずれも自動実行なし。承認フラグは使用後に戻す。

## 一度の予備iPhone確認 → 同じビルドを審査

1. Appleの処理後、版番号・ビルド番号を照合し、意図した内部グループにのみ手動追加。予備iPhoneにTestFlightからインストール。先に関連付けが取れるようオンライン、既存版を残して上書き。実ポイントを持つメイン端末を使わず、受付許可キャッシュ済み/未送信ありの端末も使わない。
2. 未承認の受付を送信しないため、**機内モードはオフ、Wi-Fiとモバイルデータは設定から個別にオフ**（他のネット接続がないことを確認）。別の予備タグの架空データで、ロック解除済み・カメラ等を閉じてタグにかざす→iOS通知→来店画面→「初回のNFC受付には通信が必要」等の停止案内。同じ回で通常URLとの挙動差、QR表示、未送信増加なしを確認。既存の許可キャッシュ/キューがないと確認できない場合は分離検証に切り替える。一般受付を有効化せず、稼働中タグを書き換えず、実データへの来店POSTと加算を行わない。本番での実加算・Push受信まで確認したとは扱わない。
3. 合格した版番号・ビルド番号を審査で選択。App Review Notesに、アカウント不要、NFCは店舗タグとiOSの通知タップが必要、移行中はQRも利用可、通信不能時は仮受付で即加算なし、と記載。審査に必要なデモ素材はAppleの審査経路のみで渡す（専用端末の実演動画、隔離したサンプル・手順を用意。実タグの鍵や公開バイパスは出さない）。録画のみで承認されるとは限らない。
4. 申請前に版・ビルド番号、プライバシーポリシーとデータ利用開示、連絡先、輸出コンプライアンス、リリース方式（手動、期限近いので段階配信は選ばない）を確認。ステータスが Pending Developer Release になったら、ストア反映には最大24時間を見込んで、受付開始より前に更新を出す。別途、本番タグの準備・実機の初回受付とロールバック判断。間に合わなければQR継続、両OS開始済みとは案内しない。

### ストア更新文案

> 店頭での来店受付にNFCを追加しました。対応するiPhoneはタグにかざし、表示された通知をタップしてください。移行期間中はQRコードでも来店受付できます。

配布が受付開始より前になる場合は冒頭を「店頭でのNFC来店受付に対応しました。受付開始までは、引き続きQRコードをご利用ください。」にする。

### 根拠

- Apple: [TestFlightで試した同じビルドの審査](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases/)、[内部テスター](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/)、[App ID capability](https://developer.apple.com/help/account/identifiers/enable-app-capabilities/)、[手動公開](https://developer.apple.com/help/app-store-connect/manage-your-apps-availability/select-an-app-store-version-release-option/)、[背景NFCと機内モード](https://developer.apple.com/documentation/corenfc/adding-support-for-background-tag-reading?changes=la)
- Codemagic: [配布](https://docs.codemagic.io/yaml-publishing/app-store-connect/)、[署名ファイルの参照](https://docs.codemagic.io/yaml-code-signing/signing-ios/)、[最高ビルド番号](https://github.com/codemagic-ci-cd/cli-tools/blob/master/docs/app-store-connect/get-latest-build-number.md)

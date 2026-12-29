# 私の図書室(Home-OPAC)

個人蔵書の検索・貸出管理システム。Next-L Enju を参考にした、Cloudflare Workers + D1 上のアプリケーションです。
仕様は [`docs/specification_v1_5.md`](docs/specification_v1_5.md)、画面の参照試作は `docs/prototype_*.html`(本番実装ではありません)。

## 技術選定

| 領域 | 採用 | 理由 |
| --- | --- | --- |
| 実行基盤 | Cloudflare Workers + 静的アセット | 仕様の前提。cron トリガで期限通知 |
| DB | D1(SQLite) | 単一利用者グループの規模に十分。部分一意インデックスで二重貸出を DB 側で防止 |
| フレームワーク | Hono + hono/jsx(SSR) | 軽量でWorkers向け。クライアントJSは最小限(スキャナ等のみ)で、既存HTML試作の見た目をそのまま CSS で再現 |
| ORM | なし(素の SQL / プリペアド) | 部分一意インデックス・`RETURNING`・バッチ(トランザクション)を明示的に扱うため |
| 認証 | OIDC(Google / Microsoft)を自前実装 + `jose` | 認可コード + PKCE + nonce、IDトークンは JWKS で署名検証 |
| QR / Code 128 | `qrcode-generator`、Code 128 は自前エンコーダ(B/C 自動切替) | 依存を減らし、数値部の Code 128C を保証 |
| QR 読み取り | `BarcodeDetector`、なければ同梱の `jsQR` | 枠内の四隅検証、複数候補は確定しない |
| メール | `cloudflare:sockets` の SMTP、Gmail API、Microsoft Graph | OAuth 資格情報は AES-GCM で暗号化保存 |

## Next-L Enju との対応

実装: 書誌/所蔵の分離、OPAC 検索(AND/OR・絞り込み・並べ替え・TSV エクスポート)、貸出・返却・延長・予約、書棚管理、利用者管理、メール通知。
雑誌は491で始まるバーコードで登録できます。雑誌名は雑誌ごとに初回だけ入力し、次の号からは年月を含めて自動で登録します。

実装しない(仕様 §9): 発注・予算・検収、雑誌の逐次刊行物管理、独自パスワード。
Enju の FRBR(Work/Expression/Manifestation/Item)のうち、本システムは Manifestation(書誌)と Item(所蔵冊子)の2階層に簡略化しています。

## デプロイ(Cloudflare Workers Builds による自動デプロイ)

GitHub リポジトリを Workers Builds に接続すると、`main` への push ごとに自動でデプロイされます。

> Workers Builds の**ビルド変数は「ビルド時のみ」参照でき、Worker の実行時には自動注入されません**([公式](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/))。
> そこで `scripts/deploy.mjs` がビルド変数(`process.env`)を読み取り、`wrangler.toml`(テンプレート)から `wrangler.generated.toml` を生成してデプロイします。

### 手順

1. Cloudflare ダッシュボード → Workers & Pages → Create → Import a repository で `Haru-1293/home-opac` を選択。
2. **Settings → Build** で次のとおり設定。
   - **ビルドコマンド: (空欄でOK)** — TypeScriptのビルドは `wrangler deploy` が内部で行うため不要です。ルートディレクトリも `/` のままで構いません
   - **デプロイコマンド: `npm run deploy`** ← 既定の `npx wrangler deploy` のままにしないでください(変数・シークレット・D1が反映されません)
3. **Settings → Build → Variables and secrets** に下表を登録(シークレットは「Secret」にチェック)。

| 名前 | 種別 | 注入先 | 説明 |
| --- | --- | --- | --- |
| `SECRET_KEY` | Secret | Worker のシークレット | メール資格情報の暗号化鍵(16文字以上のランダム値)。**初回は必須。変更すると保存済みの送信アカウントが復号できなくなります** |
| `GOOGLE_CLIENT_ID` | 変数 | `[vars]` | Google OIDC(初回の管理者ログインにGoogleかMicrosoftのどちらかは必須) |
| `GOOGLE_CLIENT_SECRET` | Secret | Worker のシークレット | |
| `GOOGLE_BOOKS_API_KEY` | Secret(任意) | Worker のシークレット | Google Books APIキー。Google Cloud で Books API を有効にして発行し、制限は「APIの制限: Books API」のみ(ウェブサイトの制限はかけない) |
| `MS_CLIENT_ID` | 変数 | `[vars]` | Microsoft OIDC |
| `MS_CLIENT_SECRET` | Secret | Worker のシークレット | |
| `MS_TENANT` | 変数(任意) | `[vars]` | 既定 `common` |
| `BOOTSTRAP_ADMIN_EMAIL` | 変数 | `[vars]` | 最初の管理者(検証済みメール)。初回ログイン後は削除してよい |
| `PUBLIC_BASE_URL` | 変数(任意) | `[vars]` | `https://lib.example.com` 形式。招待メールのURLに使用 |
| `APP_NAME` | 変数(任意) | `[vars]` | 既定「私の図書室」 |
| `D1_DATABASE_ID` | 変数(任意) | `database_id` | 未指定なら名前(下記)でD1を検索し、無ければ自動作成 |
| `D1_DATABASE_NAME` / `WORKER_NAME` | 変数(任意) | 名前の上書き | 既定 `opac` / `my-library-opac` |

4. 初回デプロイでは D1 が自動作成され(wrangler 4.45 以降の自動プロビジョニング)、続けて `migrations/` が適用されます。2回目以降は **マイグレーション → デプロイ** の順で実行します。
5. OIDC リダイレクト URI: `https://<ドメイン>/auth/callback`、メール送信 OAuth: `https://<ドメイン>/admin/mail/oauth/callback`。

### 注意

- `[vars]` はデプロイのたびにビルド変数から**全置換**されます。ダッシュボードで手入力した変数は消えるため、ビルド変数側で管理してください。ビルド変数から外した変数は次回デプロイで Worker からも消えます。
- シークレットは `--secrets-file`(一時ファイル、終了時に削除)で渡し、設定ファイルやログには出力しません。ビルド変数に未設定のシークレットは**既存値が維持**されます(追加のみで削除はされません)。
- 手元での確認: `npm run deploy:dry`(環境変数を設定して実行すると、注入される変数名と生成設定を確認できます。実際にはデプロイしません)。
- ローカル開発は従来どおり `.dev.vars` を使用します(`npm run db:migrate:local && npm run dev`)。

## パスキー(サイト独自)

Google / Microsoft でログインしたあと、マイライブラリの「利用者設定 → パスキー」から端末のパスキー(指紋・顔・PIN)を追加できます。以降はログイン画面の「パスキーでログイン」だけでログインできます(ユーザー名の入力は不要)。

- WebAuthn(`@simplewebauthn/server`)。ユーザー確認(UV)必須・常駐鍵(discoverable)必須・アテステーションなし。チャレンジは5分・1回限り。署名カウンタが巻き戻った場合は複製の疑いとして拒否。
- パスキーは**ドメイン(RP ID)に紐づきます**。`PUBLIC_BASE_URL`(未設定なら受信ホスト名)を変更すると既存のパスキーは使えなくなるため、**ドメインを確定させてから登録**してください。
- 停止中・承認待ちの利用者はパスキーでもログインできません。管理者招待の承諾にはIdPのメール検証が必要なため、パスキーでは行えません。
- 最後のログイン手段(連携アカウントとパスキーの合計が1つ)は削除・解除できません。
- 動作確認: `test/e2e/passkey.e2e.cjs`(Chromiumの仮想認証器。`wrangler dev --local` と事前のDB投入が必要)。

## 構成

```
src/index.ts          エントリ(fetch / scheduled)
scripts/deploy.mjs    ビルド変数→wrangler設定生成・D1マイグレーション・デプロイ
src/middleware.ts     セッション・CSRF・CSP・権限
src/routes/           public(OPAC・ログイン) / member(マイライブラリ) / admin, admin2(管理)
src/lib/              auth, circulation, books, mail, notify, code128, qr, isbn, csv, crypto ...
migrations/             0001_init.sql, 0002_passkeys.sql
public/               style.css, scanner.js(連続読み取り), 管理画面用JS, jsQR
test/                 単体・統合テスト(+ e2e/ パスキーE2E)(node:sqlite で D1 互換 shim を使い実 SQL を検証)
```

## 設計メモ(仕様の未確定事項に対する現状の判断)

- **管理番号**: 表示 `B000001`、Code 128 は数値部 `000001`(Code 128C)。QR は `https://<ドメイン>/i/B000001`(管理者なら管理画面、それ以外は公開書誌へ)。
- **所蔵場所**: 棚マスター(内部ID・棚種・棚番(文字列, 先頭ゼロ保持)・段数)と、所蔵冊子ごとの `棚ID + 段`。棚未設定は「所蔵場所未登録」と表示。段数を減らす際、範囲外に資料があれば拒否。資料が紐付いた棚は物理削除不可(無効化のみ)。
- **貸出ルール**: 貸出期間14日・延長14日×2回・上限10冊を既定とし、管理画面で変更可能。予約が入っている資料は延長不可。
- **管理者招待**: 一時URL(24時間・1回限り・SHA-256 ハッシュ保存)。IdP のメール検証済み かつ 招待先と一致した場合のみ昇格。Microsoft は `xms_edov` 又は個人アカウントのテナントを検証済みとみなす。
- **メール一致での自動統合はしない**。外部アカウントの追加はログイン後の「連携」からのみ。
- **書影**: 外部 URL を保存し Worker 経由でパススルー・キャッシュ。許可ホストのみ(SSRF 対策)、リダイレクトは各ホップで再検証、404 等は失敗 URL を記録して別取得元へ、一時障害は記録せず短期キャッシュで再試行ループを防止。全失敗時は管理者設定の代替画像。
- **書誌取得**: openBD > 国立国会図書館サーチ > Google Books の順で項目をマージ。NDL 書誌データの利用時は出典の表示が望まれます。各 API の利用条件は運用開始前にご確認ください。
- **分類名(NDC)**: `src/lib/ndc9.json` は日本図書館協会の[NDCデータ(NDC9版)](https://www.jla.or.jp/committees/bunrui/ndc-data/)(CC BY)から番号と日本語名称を抜き出したものです。作り直すには `node scripts/build-ndc.mjs ndc9.ttl`。国立国会図書館の書誌にはNDC10版の番号が入ることがあり、一部の項目は9版と異なります。

## 検証状況

実施済み: `tsc --noEmit`、`vitest`(ISBN・Code 128・CSV・暗号、貸出/返却/予約/延長・棚・検索の SQL 統合テスト 37 件)、`wrangler deploy --dry-run`、wrangler local での主要画面・API の手動確認。

**未確認(実環境での確認が必要)**: 実機(iPhone/Android/Windows Hello等)でのパスキー、Workers Builds 上での実デプロイ(D1の自動作成、`--secrets-file`、ビルドトークンの権限)、Google / Microsoft ログインと管理者招待の実フロー、外部書誌 API・書影の実取得、メール送信(SMTP / Gmail / Graph)、カメラによる QR 読み取りの実機動作、Code 128 の HID リーダー実機読み取り、印刷レイアウトの実寸、Cloudflare 本番環境での D1 の動作と無料枠の制限。


## ISBNの連続登録(カメラ・バーコードリーダー)

管理 > 書誌・所蔵管理 の「連続登録」で、本の裏表紙のISBNバーコード(978/979)をカメラやUSBリーダーで次々に読み取り、一覧で確認してから10冊ずつまとめて登録します(管理番号は自動採番、棚・段は全冊共通で任意指定)。

連続登録とCSV一括登録は、1回のAPI呼び出しで最大10冊を処理します。Workers無料プランは1回の呼び出しあたりの外部通信が50回まで(リダイレクトも数える)で、この方式の通信は openBD 1回 + 国立国会図書館・Google Books 各10回の最大21回です。登録済みのISBNは問い合わせません。CSVは1ファイル1,000行までです(無料プランのCPU時間の上限を考慮)。

- カメラ: 対応ブラウザは標準の `BarcodeDetector`(EAN-13)、非対応(iOS Safari等)は同梱の ZXing(`public/zxing.js`、Apache-2.0)で読み取ります。2段バーコードはISBN側(上段)だけを拾い、別々のISBNが複数見えているときは確定しません。
- 同じ本が映り続けても追加は1回。同じISBNを一覧に二重に入れることもできません(同じ本を2冊登録するときは一覧を空にしてから)。
- 一覧はタブ内(sessionStorage)に保持され、リロードしても残ります。登録済みの行は再実行しても二重登録されません。
- E2E: `FAKE_CAM=<バーコード動画.y4m> node test/e2e/isbn-camera.e2e.cjs`(Chromiumの偽カメラで読み取り〜登録まで確認)。実機カメラでの読み取り精度は未検証です。

## 大量アクセス対策

- ログイン前の操作(Google/Microsoftログインの開始、パスキーの認証要求)はD1に書き込みません。一時データは暗号化してブラウザ側に持たせます。
- `wrangler.toml` の `[[ratelimits]]` で、送信元IPごとの回数を制限します(超えると 429)。ログイン関係は60秒に20回、未ログインの蔵書検索は60回、未ログインのアクセス全体は300回。回数はCloudflareの拠点ごとの概算です。
- 拒否したリクエストも Workers の1日のリクエスト数には含まれます。大量の送信元からの攻撃まで止めるには、独自ドメインとCloudflareのWAFが必要です。

## 蔵書の管理

- **分類番号(NDC)**: 取得元は国立国会図書館サーチです。番号がない本は「書籍一覧」の上のボタンで後から取得できます(openBDとGoogle Booksには通常ありません)。
- **購入リクエスト**: 利用者はマイライブラリから ISBN・バーコード・書名で出せます。管理者は「管理機能 → 購入リクエスト」で状態と返事を更新します。ISBN・雑誌の番号があるものは、本を登録すると自動で「入荷」になります。メール送信を設定していれば、受付は管理者へ、入荷は本人へ通知します。
- **通知**: メールと同じ内容(予約の順番、返却期限、入荷、購入リクエスト、個別の配信)とお知らせは、画面右上のベルから読めます。メールの設定がなくても届きます。
- **メール**: 「管理機能 → メール配信」で送信アカウントを設定すると送れるようになります。予約の順番、返却期限の3日前、期限超過(週1回)は自動で送ります。お知らせは投稿時にチェックを入れると全員に配信し、個別には利用者を検索して選んで送れます。メールはすべてHTML形式です。同じ内容は50人ずつBccで1通にまとめ、多いときは5分ごとに分けて送ります(Cloudflare無料枠の通信回数の制限のため)。
- **サイトロゴ**: ヘッダー・タブ・ホーム画面のアイコンは「管理機能 → 設定」で差し替えられます。
- **書影のキャッシュ期間**: 「管理機能 → 設定」で変更できます(1分〜365日、初期値は1日)。
- **場所の一括変更**: 管理者は蔵書検索の結果と書籍一覧で冊子にチェックを入れ、まとめて棚・段を変更できます(表示中の20件が対象)。手元の本を読み取って移す場合は「まとめて場所を変更」を使います。
- **ISBNがない本**: 「本の登録」の下の欄で、書名の手入力だけで登録できます。登録済みの本には、書籍の管理ページから冊子を追加できます。
- **持っている本**: 同じISBN・雑誌番号の冊子があるときは確認が出ます(CSV一括登録を除く)。
- **登録ミス**: 冊子の管理ページの「登録を取り消す」で未登録のしおりに戻せます。本を手放したときは「除籍」を使ってください。
- **バックアップ**: 「管理機能 → バックアップ」で全データを1つのJSONファイルに保存し、そこから復元できます。ファイルには利用者のメールアドレスなどが含まれるので、公開しないでください。
  - 送信履歴、CSV取り込みの履歴、管理者招待は含まれません。
  - 無料プランはCPU時間の上限が小さいため、蔵書が非常に多いと保存や復元が失敗することがあります(途中で失敗してもデータは変わりません)。直近7日以内なら D1 の Time Travel でも戻せます。

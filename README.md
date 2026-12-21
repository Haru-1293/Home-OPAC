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
実装しない(仕様 §9): 購入リクエスト・発注・予算・検収、雑誌の逐次刊行物管理、独自パスワード。
Enju の FRBR(Work/Expression/Manifestation/Item)のうち、本システムは Manifestation(書誌)と Item(所蔵冊子)の2階層に簡略化しています。

## セットアップ

```bash
npm install
npx wrangler d1 create opac            # 出力された database_id を wrangler.toml に記入
npm run db:migrate:remote
npx wrangler secret put SECRET_KEY     # 他: GOOGLE_CLIENT_ID/SECRET, MS_CLIENT_ID/SECRET, BOOTSTRAP_ADMIN_EMAIL
npm run deploy
```

ローカル: `.dev.vars.example` を `.dev.vars` にコピーして `npm run db:migrate:local && npm run dev`。

- OIDC リダイレクト URI: `https://<ドメイン>/auth/callback`
- メール送信 OAuth のリダイレクト URI: `https://<ドメイン>/admin/mail/oauth/callback`(ログイン用とは別クライアント)
- **最初の管理者**: `BOOTSTRAP_ADMIN_EMAIL` と一致する、IdP でメール検証済みのアカウントで最初にログインした人が管理者になります(管理者が既にいれば無効)。以降の管理者追加は「招待」ページから。

## 構成

```
src/index.ts          エントリ(fetch / scheduled)
src/middleware.ts     セッション・CSRF・CSP・権限
src/routes/           public(OPAC・ログイン) / member(マイライブラリ) / admin, admin2(管理)
src/lib/              auth, circulation, books, mail, notify, code128, qr, isbn, csv, crypto ...
migrations/0001_init.sql
public/               style.css, scanner.js(連続読み取り), 管理画面用JS, jsQR
test/                 単体・統合テスト(node:sqlite で D1 互換 shim を使い実 SQL を検証)
```

## 設計メモ(仕様の未確定事項に対する現状の判断)

- **管理番号**: 表示 `B000001`、Code 128 は数値部 `000001`(Code 128C)。QR は `https://<ドメイン>/i/B000001`(管理者なら管理画面、それ以外は公開書誌へ)。
- **所蔵場所**: 棚マスター(内部ID・棚種・棚番(文字列, 先頭ゼロ保持)・段数)と、所蔵冊子ごとの `棚ID + 段`。棚未設定は「所蔵場所未登録」と表示。段数を減らす際、範囲外に資料があれば拒否。資料が紐付いた棚は物理削除不可(無効化のみ)。
- **貸出ルール**: 貸出期間14日・延長14日×2回・上限10冊を既定とし、管理画面で変更可能。予約が入っている資料は延長不可。
- **管理者招待**: 一時URL(24時間・1回限り・SHA-256 ハッシュ保存)。IdP のメール検証済み かつ 招待先と一致した場合のみ昇格。Microsoft は `xms_edov` 又は個人アカウントのテナントを検証済みとみなす。
- **メール一致での自動統合はしない**。外部アカウントの追加はログイン後の「連携」からのみ。
- **書影**: 外部 URL を保存し Worker 経由でパススルー・キャッシュ。許可ホストのみ(SSRF 対策)、リダイレクトは各ホップで再検証、404 等は失敗 URL を記録して別取得元へ、一時障害は記録せず短期キャッシュで再試行ループを防止。全失敗時は管理者設定の代替画像。
- **書誌取得**: openBD > 国立国会図書館サーチ > Google Books の順で項目をマージ。NDL 書誌データの利用時は出典の表示が望まれます。各 API の利用条件は運用開始前にご確認ください。

## 検証状況

実施済み: `tsc --noEmit`、`vitest`(ISBN・Code 128・CSV・暗号、貸出/返却/予約/延長・棚・検索の SQL 統合テスト 37 件)、`wrangler deploy --dry-run`、wrangler local での主要画面・API の手動確認。

**未確認(実環境での確認が必要)**: Google / Microsoft ログインと管理者招待の実フロー、外部書誌 API・書影の実取得、メール送信(SMTP / Gmail / Graph)、カメラによる QR 読み取りの実機動作、Code 128 の HID リーダー実機読み取り、印刷レイアウトの実寸、Cloudflare 本番環境での D1 の動作と無料枠の制限。

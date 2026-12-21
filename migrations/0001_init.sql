-- 私の図書室 初期スキーマ (Cloudflare D1 / SQLite)
PRAGMA foreign_keys = ON;

-- ===== 設定 =====
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO settings (key, value) VALUES
  ('registration_mode', 'invite'),          -- invite | approval | open
  ('loan_days', '14'),
  ('renew_days', '14'),
  ('max_renewals', '2'),
  ('max_loans', '10'),
  ('placeholder_cover_url', ''),
  ('next_control_number', '1');

-- ===== 利用者 =====
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  email TEXT,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending','suspended')),
  card_id TEXT NOT NULL UNIQUE,              -- 貸出カード識別子(ランダム。個人情報なし)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  iss TEXT NOT NULL,
  sub TEXT NOT NULL,
  provider TEXT NOT NULL,
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (iss, sub)
);
CREATE INDEX idx_identities_user ON identities(user_id);
CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  provider TEXT NOT NULL,
  purpose TEXT NOT NULL,                     -- login | link | admin_invite
  user_id TEXT,                              -- link時の対象
  invite_code TEXT,
  admin_token_hash TEXT,
  return_to TEXT,
  payload TEXT,                              -- メール送信アカウント認可時の暗号化済み一時データ
  expires_at TEXT NOT NULL
);

-- ===== 招待 =====
CREATE TABLE member_invite_codes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','revoked')),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE member_invite_uses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code_id TEXT NOT NULL REFERENCES member_invite_codes(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  used_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE admin_invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','used','revoked','expired')),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  used_by TEXT REFERENCES users(id)
);

-- ===== 棚 =====
CREATE TABLE shelves (
  id TEXT PRIMARY KEY,                       -- 内部棚ID(不変)
  kind TEXT NOT NULL,                        -- 棚種
  number TEXT NOT NULL,                      -- 棚番(先頭ゼロ保持のためTEXT)
  tiers INTEGER NOT NULL CHECK (tiers > 0),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (kind, number)
);

-- ===== 書誌 =====
CREATE TABLE manifestations (
  id TEXT PRIMARY KEY,
  isbn13 TEXT UNIQUE,
  title TEXT NOT NULL,
  title_kana TEXT,
  subtitle TEXT,
  authors TEXT NOT NULL DEFAULT '',          -- 表示用(; 区切り)
  publisher TEXT NOT NULL DEFAULT '',
  pub_date TEXT,
  series TEXT,
  ndc TEXT,
  subjects TEXT,
  description TEXT,
  cover_url TEXT,
  cover_failed_urls TEXT NOT NULL DEFAULT '[]',
  source TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_manif_title ON manifestations(title);
CREATE INDEX idx_manif_created ON manifestations(created_at);

-- ===== 所蔵(個別冊子) =====
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  control_number INTEGER NOT NULL UNIQUE,    -- 管理番号 B000001 の数値部
  manifestation_id TEXT REFERENCES manifestations(id),  -- NULL=しおり先行発行(未登録)
  shelf_id TEXT REFERENCES shelves(id),
  tier INTEGER,
  call_number TEXT,
  loan_type TEXT NOT NULL DEFAULT 'standard',
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','on_loan','withdrawn')),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  withdrawn_at TEXT
);
CREATE INDEX idx_items_manif ON items(manifestation_id);
CREATE INDEX idx_items_shelf ON items(shelf_id, tier);

-- ===== 貸出 =====
CREATE TABLE loans (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  loaned_at TEXT NOT NULL DEFAULT (datetime('now')),
  due_date TEXT NOT NULL,
  renewals INTEGER NOT NULL DEFAULT 0,
  returned_at TEXT,
  processed_by TEXT REFERENCES users(id)
);
-- 二重貸出防止: 1冊につき未返却は1件のみ(DB一意制約)
CREATE UNIQUE INDEX uq_loans_open_item ON loans(item_id) WHERE returned_at IS NULL;
CREATE INDEX idx_loans_user ON loans(user_id, returned_at);

CREATE TABLE reservations (
  id TEXT PRIMARY KEY,
  manifestation_id TEXT NOT NULL REFERENCES manifestations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','ready','fulfilled','canceled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  ready_at TEXT
);
CREATE UNIQUE INDEX uq_resv_active ON reservations(manifestation_id, user_id) WHERE status IN ('waiting','ready');
CREATE INDEX idx_resv_manif ON reservations(manifestation_id, status, created_at);

-- ===== 気になった本(未所有) =====
CREATE TABLE wishlist (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  manifestation_id TEXT NOT NULL REFERENCES manifestations(id),
  memo TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, manifestation_id)
);

-- ===== メール =====
CREATE TABLE mail_accounts (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('gmail','microsoft','smtp')),
  from_address TEXT NOT NULL,
  secret_enc TEXT NOT NULL,                  -- AES-GCMで暗号化したJSON(資格情報)
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE mail_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  is_html INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE mail_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT,
  to_address TEXT NOT NULL,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL CHECK (status IN ('queued','sent','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  payload TEXT,                              -- 再試行用(件名/本文/添付はサイズ制限のため保存しない)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT
);
CREATE INDEX idx_maillog_status ON mail_log(status, created_at);

-- ===== 監査 =====
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_audit_created ON audit_log(created_at);

-- ===== CSV一括登録ジョブ =====
CREATE TABLE import_jobs (
  id TEXT PRIMARY KEY,
  created_by TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'running',
  total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  held INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE import_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  control_number INTEGER,
  isbn TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','done','held','failed')),
  message TEXT
);
CREATE INDEX idx_import_rows_job ON import_rows(job_id, state);

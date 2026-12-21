-- サイト独自のパスキー(WebAuthn)
CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,                       -- credential ID (base64url)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,                  -- COSE公開鍵 (base64url)
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT,                           -- JSON配列
  device_type TEXT,                          -- singleDevice | multiDevice
  backed_up INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT 'パスキー',
  rp_id TEXT NOT NULL,                       -- 登録時のRP ID(ドメイン変更の検知用)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);
CREATE INDEX idx_passkeys_user ON passkeys(user_id);

CREATE TABLE webauthn_challenges (
  id_hash TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('register','login')),
  user_id TEXT,                              -- register時の対象
  expires_at TEXT NOT NULL
);

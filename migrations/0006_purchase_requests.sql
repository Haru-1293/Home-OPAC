-- 購入リクエスト。書誌(manifestations)は作らず、書名などを控える。蔵書に登録されたら ISBN/JAN の一致で「入荷」にする
CREATE TABLE purchase_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  isbn13 TEXT,
  jan TEXT,
  title TEXT NOT NULL,
  authors TEXT NOT NULL DEFAULT '',
  memo TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','planned','declined','arrived')),
  reply TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_requests_status ON purchase_requests(status, created_at);
CREATE INDEX idx_requests_user ON purchase_requests(user_id, created_at);
CREATE UNIQUE INDEX uq_requests_isbn ON purchase_requests(user_id, isbn13) WHERE isbn13 IS NOT NULL AND status IN ('pending','planned');
CREATE UNIQUE INDEX uq_requests_jan ON purchase_requests(user_id, jan) WHERE jan IS NOT NULL AND status IN ('pending','planned');

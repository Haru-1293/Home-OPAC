-- 雑誌: 号ごとの書誌はJANで識別し、誌名は雑誌コードごとに1回だけ登録する
ALTER TABLE manifestations ADD COLUMN jan TEXT;
CREATE UNIQUE INDEX idx_manifestations_jan ON manifestations(jan) WHERE jan IS NOT NULL;
CREATE TABLE magazines (
  code TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

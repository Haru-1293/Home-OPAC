-- トップに表示するお知らせ
CREATE TABLE announcements (
  id TEXT PRIMARY KEY,
  tag TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- サイト内の通知。メールと同じ内容とお知らせを、利用者ごとに残す
CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT,
  ref TEXT,                                  -- お知らせの id(削除したら通知も消す)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  read_at TEXT
);
CREATE INDEX idx_notifications_user ON notifications(user_id, id);
CREATE INDEX idx_notifications_unread ON notifications(user_id) WHERE read_at IS NULL;
CREATE INDEX idx_notifications_ref ON notifications(ref) WHERE ref IS NOT NULL;
-- これまでのお知らせは既読として入れておく
INSERT INTO notifications(user_id,kind,title,body,ref,created_at,read_at)
  SELECT u.id,'announcement',a.tag,a.body,a.id,a.created_at,datetime('now') FROM announcements a CROSS JOIN users u WHERE u.status='active' ORDER BY a.created_at;

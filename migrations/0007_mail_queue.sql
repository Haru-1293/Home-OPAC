-- 受取可能の通知を送ったかどうか。この列より前に受取可能になった予約は、通知済みとして扱う
ALTER TABLE reservations ADD COLUMN notified_at TEXT;
UPDATE reservations SET notified_at=ready_at WHERE status='ready';

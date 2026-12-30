-- 著者の読み(かな検索用)と価格(本体、円)
ALTER TABLE manifestations ADD COLUMN authors_kana TEXT;
ALTER TABLE manifestations ADD COLUMN price INTEGER;
ALTER TABLE purchase_requests ADD COLUMN price INTEGER;

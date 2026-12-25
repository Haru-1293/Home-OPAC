-- 失敗判定の不具合で「取得できない」と誤って記録された書影を、もう一度取得できるようにする
UPDATE manifestations SET cover_failed_urls = '[]';

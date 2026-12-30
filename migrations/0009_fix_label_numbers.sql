-- openBD の叢書番号が書名の末尾に付いていたものを直し、番号はシリーズへ移す。出版日の書き方もそろえる
UPDATE manifestations SET series = series || ' ; ' || substr(title, -3), title = substr(title, 1, length(title) - 4), updated_at = datetime('now')
  WHERE source LIKE 'openBD%' AND series LIKE '%新書%' AND title GLOB '* [0-9][0-9][0-9]';
UPDATE manifestations SET series = series || ' ; ' || substr(title, instr(title, ' ジ') + 1), title = substr(title, 1, instr(title, ' ジ') - 1), updated_at = datetime('now')
  WHERE source LIKE 'openBD%' AND series LIKE '%文庫%' AND title GLOB '* ジ?-[0-9]*-[0-9]*';
UPDATE manifestations SET pub_date = substr(pub_date, 1, 4) || '-' || substr(pub_date, 5, 2) WHERE pub_date GLOB '[12][0-9][0-9][0-9][01][0-9]';

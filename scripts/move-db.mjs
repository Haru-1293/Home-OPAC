// D1 の地域移動: 米国東部の「opac」から、アジアの「opac-apac」へ一度だけコピーして切り替える。
// opac-apac がアカウントに無ければ何もしない。コピーや件数の確認に失敗したらデプロイを中止する(古いDBのまま動き続ける)
export const MOVE = { from: 'opac', to: 'opac-apac' };
const MARK = '_db_moved';

/** d1 list の結果と、今の設定が指す database_id から、切り替えの対象かを決める */
export function planMove(listJson, currentId) {
  const list = JSON.parse(listJson), id = (name) => list.find((d) => d.name === name)?.uuid ?? null;
  const from = id(MOVE.from), to = id(MOVE.to);
  // 古いDBを削除した後(from も currentId も無い)でも、空の「opac」を作り直さずに新しい方を使う
  const target = currentId === to || (from ? currentId === from : currentId === null);
  return to && target ? { from, to } : null;
}

/**
 * query(db, sql) は結果の行を返す。db は 'old' か 'new'。
 * 戻り値 done: 移行済み / copied: 今コピーした(デプロイ成功後に mark() を呼ぶ)
 */
export function copyDatabase({ query, exportOld, importNew, log = console.log }) {
  const tables = (db) => query(db, `SELECT name FROM sqlite_master WHERE type='table' AND substr(name,1,7)<>'sqlite_' AND substr(name,1,3)<>'_cf' ORDER BY name`).map((r) => r.name);
  const counts = (db, names) => query(db, 'SELECT ' + names.map((n) => `(SELECT COUNT(*) FROM "${n}") AS "${n}"`).join(', '))[0];
  const existing = tables('new');
  if (existing.includes(MARK)) return 'done';
  if (existing.length) throw new Error(`${MOVE.to} が空ではなく、移行済みの印もありません。中身を確認して、作り直してから再実行してください`);
  log(`▶ D1 を ${MOVE.from} から ${MOVE.to} へコピーします`);
  exportOld(); importNew();
  const names = tables('old'), a = counts('old', names), b = counts('new', names);
  const diff = names.filter((n) => a[n] !== b[n]);
  if (diff.length) throw new Error(`件数が一致しません: ${diff.map((n) => `${n}(${a[n]} → ${b[n]})`).join(', ')}`);
  log('✔ 件数が一致しました: ' + names.map((n) => `${n}=${a[n]}`).join(' '));
  return 'copied';
}

export const markSql = `CREATE TABLE IF NOT EXISTS ${MARK}(at TEXT); INSERT INTO ${MARK} VALUES(datetime('now'));`;

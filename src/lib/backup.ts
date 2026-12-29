/** 全データのバックアップと復元。ログイン中の状態や1回限りの一時データは含めない */

/** 親テーブルが先(復元時はこの順に入れ、逆順に消す) */
export const BACKUP_TABLES = ['settings', 'users', 'identities', 'passkeys', 'member_invite_codes', 'member_invite_uses', 'shelves', 'manifestations', 'magazines', 'items', 'loans', 'reservations', 'wishlist', 'purchase_requests', 'announcements', 'notifications', 'mail_accounts', 'mail_templates', 'audit_log'] as const;
/** バックアップしないが users を参照するので、復元の前に空にする */
const CLEAR_ONLY = ['admin_invites', 'import_rows', 'import_jobs', 'sessions'];
const APP = 'home-opac', VERSION = 1;
type Row = Record<string, unknown>;
export interface Backup { app: string; version: number; created_at: string; tables: Record<string, Row[]> }

export async function exportBackup(db: D1Database): Promise<Backup> {
  // batch は1つのトランザクションなので、途中の貸出などで食い違わない
  const rs = await db.batch<Row>(BACKUP_TABLES.map((t) => db.prepare(`SELECT * FROM ${t}`)));
  return { app: APP, version: VERSION, created_at: new Date().toISOString(), tables: Object.fromEntries(BACKUP_TABLES.map((t, i) => [t, rs[i]!.results])) };
}

export class RestoreError extends Error {}

/** D1の1値は2MBまでなので分けて渡す */
function chunks(rows: Row[], max = 400_000): string[] {
  const out: string[] = []; let cur: string[] = [], size = 0;
  for (const r of rows) {
    const s = JSON.stringify(r);
    if (cur.length && size + s.length > max) { out.push(`[${cur.join(',')}]`); cur = []; size = 0; }
    cur.push(s); size += s.length + 1;
  }
  if (cur.length) out.push(`[${cur.join(',')}]`);
  return out;
}

/**
 * 現在のデータを消してバックアップの内容に置き換える。全体が1つのトランザクションで、失敗すれば何も変わらない。
 * 操作した管理者がログインできなくなる内容は拒否し、今のログインは維持する。
 */
export async function restoreBackup(db: D1Database, text: string, me: { id: string; sessionHash: string }): Promise<Record<string, number>> {
  let b: Backup;
  try { b = JSON.parse(text); } catch { throw new RestoreError('ファイルを読み取れません(JSONではありません)'); }
  if (b?.app !== APP || b.version !== VERSION || !b.tables) throw new RestoreError('このアプリのバックアップファイルではありません');
  // 購入リクエスト・サイト内通知の機能より前に取ったバックアップには、この表がない
  b.tables.purchase_requests ??= [];
  b.tables.notifications ??= [];
  for (const t of BACKUP_TABLES) {
    const rows = b.tables[t];
    if (!Array.isArray(rows) || rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) throw new RestoreError(`ファイルが壊れています(${t})`);
  }
  const admin = b.tables.users!.find((u) => u.id === me.id);
  const canLogin = [...b.tables.identities!, ...b.tables.passkeys!].some((x) => x.user_id === me.id);
  if (!admin || admin.role !== 'admin' || admin.status !== 'active' || !canLogin) throw new RestoreError('このバックアップには、あなたの管理者アカウントが含まれていません。復元するとログインできなくなるため中止しました');

  const session = await db.prepare('SELECT * FROM sessions WHERE id_hash=?').bind(me.sessionHash).first<Row>();
  const next = await db.prepare("SELECT CAST(value AS INTEGER) v FROM settings WHERE key='next_control_number'").first<{ v: number }>();
  const stmts: D1PreparedStatement[] = [...CLEAR_ONLY, ...[...BACKUP_TABLES].reverse()].map((t) => db.prepare(`DELETE FROM ${t}`));
  const insert = async (table: string, rows: Row[]) => {
    if (!rows.length) return;
    const live = (await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>()).results.map((c) => c.name);
    // 列名は実際のテーブルにあるものだけを使う(ファイルの内容をSQLに入れない)
    const cols = live.filter((c) => rows.some((r) => c in r));
    if (!cols.length) throw new RestoreError(`ファイルが壊れています(${table})`);
    const sql = `INSERT INTO ${table}(${cols.join(',')}) SELECT ${cols.map((c) => `json_extract(value,'$.${c}')`).join(',')} FROM json_each(?)`;
    for (const part of chunks(rows)) stmts.push(db.prepare(sql).bind(part));
  };
  for (const t of BACKUP_TABLES) await insert(t, b.tables[t]!);
  if (session) await insert('sessions', [session]);
  // 発行済みの管理番号(印刷したしおり)を再発行しないよう、採番は戻さない
  if (next) stmts.push(db.prepare("UPDATE settings SET value=? WHERE key='next_control_number' AND CAST(value AS INTEGER)<?").bind(String(next.v), next.v));
  try { await db.batch(stmts); }
  catch (e) { console.error('restore', e); throw new RestoreError('復元できませんでした(データは変更していません)'); }
  return Object.fromEntries(BACKUP_TABLES.map((t) => [t, b.tables[t]!.length]));
}

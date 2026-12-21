import type { SessionUser } from '../env';

/** SQLite互換の UTC 日時文字列 */
export function ts(d = new Date()): string { return d.toISOString().slice(0, 19).replace('T', ' '); }
export function addMs(ms: number, from = new Date()): string { return ts(new Date(from.getTime() + ms)); }
/** JST(UTC+9)の日付 YYYY-MM-DD */
export function jstDate(d = new Date()): string { return new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10); }
export function addDays(date: string, n: number): string {
  const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}

export async function getSetting(db: D1Database, key: string, fallback = ''): Promise<string> {
  const r = await db.prepare('SELECT value FROM settings WHERE key=?').bind(key).first<{ value: string }>();
  return r?.value ?? fallback;
}
export async function getSettingInt(db: D1Database, key: string, fallback: number): Promise<number> {
  const n = parseInt(await getSetting(db, key, String(fallback)), 10);
  return Number.isFinite(n) ? n : fallback;
}
export async function setSetting(db: D1Database, key: string, value: string): Promise<void> {
  await db.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(key, value).run();
}
export async function audit(db: D1Database, actor: SessionUser | string | null, action: string, target?: string, detail?: unknown): Promise<void> {
  const actorId = actor && typeof actor === 'object' ? actor.id : actor;
  await db.prepare('INSERT INTO audit_log(actor_id,action,target,detail) VALUES(?,?,?,?)')
    .bind(actorId, action, target ?? null, detail === undefined ? null : JSON.stringify(detail)).run();
}
/** LIKE用エスケープ(ESCAPE '\') */
export function likeEscape(s: string): string { return s.replace(/[\\%_]/g, (c) => '\\' + c); }

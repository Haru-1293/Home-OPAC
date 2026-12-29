/**
 * 送信待ちキュー(mail_log の status='queued')。
 * Workers の無料枠は1回の呼び出しの外部通信が50回までなので、多人数への配信は少しずつ送る(5分ごとのCronが残りを送る)
 */
import type { Bindings } from '../env';
import { sendLogged } from './mail';

export interface QueuedMail { to: string; subject: string; text: string; html?: string }
export const hasMailAccount = async (db: D1Database) => !!(await db.prepare('SELECT 1 FROM mail_accounts LIMIT 1').first());

const INSERT = "INSERT INTO mail_log(account_id,to_address,subject,kind,status,attempts,payload)";
export function queueStmt(db: D1Database, m: QueuedMail, kind: string, accountId: string | null = null): D1PreparedStatement {
  return db.prepare(`${INSERT} VALUES(?,?,?,?,'queued',0,?)`).bind(accountId, m.to, m.subject, kind, JSON.stringify({ text: m.text, html: m.html }));
}
export async function queueMails(db: D1Database, mails: QueuedMail[], kind: string, accountId: string | null = null): Promise<void> {
  if (mails.length) await db.batch(mails.map((m) => queueStmt(db, m, kind, accountId)));
}
/** メールアドレスを登録している有効な利用者全員に、同じ内容を送信待ちにする。件数を返す */
export async function queueToAllUsers(db: D1Database, subject: string, text: string, kind: string): Promise<number> {
  const r = await db.prepare(`${INSERT} SELECT NULL,email,?,?,'queued',0,? FROM users WHERE status='active' AND email IS NOT NULL AND email<>''`).bind(subject, kind, JSON.stringify({ text })).run();
  return r.meta.changes;
}

/** 送信待ちを古い順に送る。取り出した行には印(sent_at)を付け、同時に走っても二重に送らない */
export async function flushMailQueue(env: Bindings, limit: number): Promise<number> {
  if (!(await hasMailAccount(env.DB))) return 0;
  const rows = (await env.DB.prepare(`UPDATE mail_log SET sent_at=datetime('now') WHERE id IN (SELECT id FROM mail_log WHERE status='queued' AND (sent_at IS NULL OR sent_at<datetime('now','-10 minutes')) ORDER BY id LIMIT ?) RETURNING id,account_id,to_address,subject,kind,payload`)
    .bind(limit).all<{ id: number; account_id: string | null; to_address: string; subject: string; kind: string; payload: string | null }>()).results;
  for (const r of rows) {
    const p = r.payload ? JSON.parse(r.payload) as { text?: string; html?: string } : {};
    await sendLogged(env, r.account_id, { to: [r.to_address], subject: r.subject, text: p.text, html: p.html, fromName: env.APP_NAME }, r.kind, r.id);
  }
  return rows.length;
}

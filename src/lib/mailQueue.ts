/**
 * 送信待ちキュー(mail_log の status='queued')。
 * Workers の無料枠は1回の呼び出しの外部通信が50回までなので、多人数への配信は少しずつ送る(5分ごとのCronが残りを送る)
 */
import type { Bindings } from '../env';
import { deliver, getAccount, type Attachment, type OutMail } from './mail';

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

/** 同じ内容をまとめて送るときの、1通あたりの宛先の上限(Gmailは1通500件を超えるとエラー) */
export const BCC_MAX = 50;
type Content = Omit<OutMail, 'from' | 'to' | 'bcc'>;
type Account = NonNullable<Awaited<ReturnType<typeof getAccount>>>;

/** 1通を送る。宛先が複数なら全員Bccにして、互いのアドレスが見えないようにする(To は送信元) */
async function sendOne(env: Bindings, acc: Account, mail: Content, recipients: string[]): Promise<string | null> {
  const dest = recipients.length === 1 ? { to: recipients } : { to: [acc.from_address], bcc: recipients };
  try { await deliver(env, acc.secret_enc, { ...mail, ...dest, from: acc.from_address, fromName: env.APP_NAME }); return null; }
  catch (e) { return (e instanceof Error ? e.message : String(e)).slice(0, 500); }
}

/**
 * 手動配信をその場で送る。内容が同じ宛先は1通にまとめる。履歴は宛先ごとに残す(再試行はその人だけに送る)
 */
export async function sendNow(env: Bindings, accountId: string | null, groups: MailGroup[], kind: string, attachments?: Attachment[]): Promise<{ ok: number; ng: number; error: string }> {
  const acc = await getAccount(env.DB, accountId); let ok = 0, ng = 0, error = '';
  for (const g of groups) {
    const err = acc ? await sendOne(env, acc, { ...g.mail, attachments }, g.to) : '送信アカウントが設定されていません';
    if (err) { ng += g.to.length; error ||= err; } else ok += g.to.length;
    await env.DB.prepare(`INSERT INTO mail_log(account_id,to_address,subject,kind,status,attempts,error,payload,sent_at) SELECT ?,value,?,?,?,1,?,?,CASE WHEN ? IS NULL THEN datetime('now') END FROM json_each(?)`)
      .bind(acc?.id ?? null, g.mail.subject, kind, err ? 'failed' : 'sent', err, JSON.stringify({ text: g.mail.text, html: g.mail.html }).slice(0, 60000), err, JSON.stringify(g.to)).run();
  }
  return { ok, ng, error };
}

export interface MailGroup { mail: { subject: string; text: string; html?: string }; to: string[] }
/** 件名と本文が同じものを、BCC_MAX 件ずつの組にする */
export function groupMails(mails: QueuedMail[]): MailGroup[] {
  const by = new Map<string, MailGroup[]>();
  for (const { to, ...mail } of mails) {
    const key = JSON.stringify([mail.subject, mail.text, mail.html]);
    const list = by.get(key) ?? []; by.set(key, list);
    const last = list[list.length - 1];
    if (last && last.to.length < BCC_MAX) last.to.push(to); else list.push({ mail, to: [to] });
  }
  return [...by.values()].flat();
}

type Row = { id: number; account_id: string | null; to_address: string; subject: string; kind: string; payload: string | null };
// 取り出した行には印(sent_at)を付け、同時に走っても二重に送らない。印が10分以上前のものは取り直す
const FREE = "status='queued' AND (sent_at IS NULL OR sent_at<datetime('now','-10 minutes'))";
const claim = async (db: D1Database, where: string, limit: number, ...binds: unknown[]) =>
  (await db.prepare(`UPDATE mail_log SET sent_at=datetime('now') WHERE id IN (SELECT id FROM mail_log WHERE ${FREE} ${where} ORDER BY id LIMIT ?) RETURNING id,account_id,to_address,subject,kind,payload`).bind(...binds, limit).all<Row>()).results;

/** 送信待ちを古い順に、最大 limit 通送る。同じ内容の宛先は1通(Bcc)にまとめる */
export async function flushMailQueue(env: Bindings, limit: number): Promise<number> {
  const db = env.DB; if (!(await hasMailAccount(db))) return 0;
  let done = 0;
  for (let n = 0; n < limit; n++) {
    const [first] = await claim(db, '', 1); if (!first) break;
    const rest = await claim(db, 'AND account_id IS ? AND subject=? AND kind=? AND payload IS ?', BCC_MAX - 1, first.account_id, first.subject, first.kind, first.payload);
    const rows = [first, ...rest], acc = await getAccount(db, first.account_id);
    const p = first.payload ? JSON.parse(first.payload) as { text?: string; html?: string } : {};
    const err = acc ? await sendOne(env, acc, { subject: first.subject, text: p.text, html: p.html }, rows.map((r) => r.to_address)) : '送信アカウントが見つかりません';
    await db.prepare(`UPDATE mail_log SET status=?, error=?, attempts=attempts+1, sent_at=CASE WHEN ? IS NULL THEN datetime('now') ELSE sent_at END WHERE id IN (SELECT value FROM json_each(?))`)
      .bind(err ? 'failed' : 'sent', err, err, JSON.stringify(rows.map((r) => r.id))).run();
    done += rows.length;
  }
  return done;
}

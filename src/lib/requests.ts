/** 購入リクエスト: 受付、入荷の自動判定、メール通知 */
import type { Bindings } from '../env';
import { uuid } from './crypto';
import { hasMailAccount, queueMails, queueStmt, flushMailQueue } from './mailQueue';
import { noticeStmt, noticeUsers } from './notices';
import { fillMail, loadTemplate, noticeText } from './mailTemplates';
import { lookupIsbn } from './books';
import { normalizeIsbn } from './isbn';
import { parseMagazineJan } from './magazine';

export const REQUEST_STATUS = { pending: '検討中', planned: '購入予定', declined: '見送り', arrived: '入荷' } as const;
export type RequestStatus = keyof typeof REQUEST_STATUS;
/** 1人が同時に出せる件数(管理者へのメールが増えすぎないように) */
export const OPEN_REQUEST_MAX = 20;

export interface NewRequest { isbn?: string; title?: string; authors?: string; memo?: string }
type Res = { ok: true; id: string; title: string } | { ok: false; error: string };

export async function createRequest(env: Bindings, userId: string, f: NewRequest): Promise<Res> {
  const db = env.DB, raw = String(f.isbn ?? '').trim();
  const mag = raw ? parseMagazineJan(raw) : null, isbn = raw && !mag ? normalizeIsbn(raw) : null;
  if (raw && !mag && !isbn) return { ok: false, error: 'ISBNが正しくありません' };
  const jan = mag?.jan ?? null;
  let title = String(f.title ?? '').trim().slice(0, 300), authors = String(f.authors ?? '').trim().slice(0, 300);
  let price: number | null = null;
  if (!raw && !title) return { ok: false, error: 'ISBNか書名を入力してください' };
  const open = await db.prepare("SELECT COUNT(*) n FROM purchase_requests WHERE user_id=? AND status IN ('pending','planned')").bind(userId).first<{ n: number }>();
  if ((open?.n ?? 0) >= OPEN_REQUEST_MAX) return { ok: false, error: `受付中のリクエストは${OPEN_REQUEST_MAX}件までです。不要なものを取り消してください` };
  if (isbn || jan) {
    const m = await db.prepare(`SELECT m.title,m.authors,m.price,(SELECT COUNT(*) FROM items i WHERE i.manifestation_id=m.id AND i.status<>'withdrawn') n FROM manifestations m WHERE ${isbn ? 'm.isbn13' : 'm.jan'}=?`).bind(isbn ?? jan).first<{ title: string; authors: string; price: number | null; n: number }>();
    if (m && m.n > 0) return { ok: false, error: `「${m.title}」は蔵書にあります。検索して予約してください` };
    if (m) { title = m.title; authors = m.authors; price = m.price; }
    else if (isbn) {
      const b = await lookupIsbn(isbn, [], env.GOOGLE_BOOKS_API_KEY);
      if (b) { title = b.title; authors = b.authors; price = b.price ?? null; }
    }
    if (!title) return { ok: false, error: '書誌情報を取得できませんでした。書名も入力してください' };
  }
  const id = uuid();
  try {
    await db.prepare('INSERT INTO purchase_requests(id,user_id,isbn13,jan,title,authors,memo,price) VALUES(?,?,?,?,?,?,?,?)')
      .bind(id, userId, isbn, jan, title, authors, String(f.memo ?? '').trim().slice(0, 200), price).run();
  } catch { return { ok: false, error: `「${title}」はすでにリクエストしています` }; }
  return { ok: true, id, title };
}

export async function notifyNewRequest(env: Bindings, id: string): Promise<void> {
  const r = await env.DB.prepare('SELECT r.title,r.authors,r.isbn13,r.jan,r.memo,u.display_name FROM purchase_requests r JOIN users u ON u.id=r.user_id WHERE r.id=?').bind(id).first<any>();
  if (!r) return;
  const admins = (await env.DB.prepare("SELECT id,email FROM users WHERE role='admin' AND status='active' LIMIT 10").all<{ id: string; email: string | null }>()).results;
  const tpl = await loadTemplate(env.DB, 'purchase_request');
  const m = fillMail(tpl.subject, tpl.body, { requester: r.display_name, title: r.title, authors: r.authors, isbn: r.isbn13 ?? r.jan ?? '-', memo: r.memo, app: env.APP_NAME }, env.PUBLIC_BASE_URL?.replace(/\/$/, '') ?? '');
  await noticeUsers(env.DB, admins.map((a) => a.id), { kind: 'purchase_request', title: m.subject, body: m.text, link: '/admin/requests' });
  if (!(await hasMailAccount(env.DB))) return;
  await queueMails(env.DB, admins.filter((a) => a.email).map((a) => ({ to: a.email!, subject: m.subject, text: m.text, html: m.html })), 'purchase_request');
  await flushMailQueue(env, 5);
}

/** 蔵書に登録された本の、受付中のリクエストを「入荷」にする。変えた行の id を返す(同じ行は一度しか返らない) */
export async function markArrived(db: D1Database): Promise<string[]> {
  const owned = (col: 'isbn13' | 'jan') => `(${col} IS NOT NULL AND EXISTS (SELECT 1 FROM manifestations m JOIN items i ON i.manifestation_id=m.id AND i.status<>'withdrawn' WHERE m.${col}=purchase_requests.${col}))`;
  const r = await db.prepare(`UPDATE purchase_requests SET status='arrived', updated_at=datetime('now') WHERE status IN ('pending','planned') AND (${owned('isbn13')} OR ${owned('jan')}) RETURNING id`).all<{ id: string }>();
  return r.results.map((x) => x.id);
}

/** 入荷を知らせる(サイト内の通知と、メールの送信待ち。送信は呼び出し側かCron) */
export async function notifyArrived(env: Bindings, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const mail = await hasMailAccount(env.DB);
  const rows = (await env.DB.prepare("SELECT r.title,u.id uid,u.email,u.display_name FROM purchase_requests r JOIN users u ON u.id=r.user_id WHERE r.id IN (SELECT value FROM json_each(?)) AND u.status='active'")
    .bind(JSON.stringify(ids)).all<{ title: string; uid: string; email: string | null; display_name: string }>()).results;
  if (!rows.length) return;
  const tpl = await loadTemplate(env.DB, 'request_arrived'), base = env.PUBLIC_BASE_URL?.replace(/\/$/, '') ?? '';
  await env.DB.batch(rows.flatMap((r) => {
    const m = fillMail(tpl.subject, tpl.body, { name: r.display_name, title: r.title, app: env.APP_NAME }, base);
    return [noticeStmt(env.DB, r.uid, { kind: 'request_arrived', title: m.subject, body: noticeText(m.text), link: '/my-library#requests' }),
      ...(mail && r.email ? [queueStmt(env.DB, { to: r.email, subject: m.subject, text: m.text, html: m.html }, 'request_arrived')] : [])];
  }));
}

/** 自動で送るメール(返却期限、予約の受取可能)。どれも送信待ちに入れてから送る */
import type { Bindings } from '../env';
import { formatControl } from './control';
import { addDays, getSetting, jstDate } from './db';
import { fillMail, loadTemplate, noticeText } from './mailTemplates';
import { promoteReservations } from './circulation';
import { flushMailQueue, hasMailAccount, queueStmt } from './mailQueue';
import { noticeStmt } from './notices';

export const siteUrl = (env: Bindings) => env.PUBLIC_BASE_URL?.replace(/\/$/, '') ?? '';
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** 返却期限の3日前からのお知らせ(1回)と、期限超過の通知(超過の翌日から毎日。設定で週1回にもできる)。サイト内の通知に残し、メールは送信待ちにする */
export async function sendDueNotices(env: Bindings, today = jstDate()): Promise<{ notified: number }> {
  const db = env.DB, mail = await hasMailAccount(db), base = siteUrl(env);
  const weekly = (await getSetting(db, 'overdue_mail')) === 'weekly';
  const tpl = { due_soon: await loadTemplate(db, 'due_soon'), overdue: await loadTemplate(db, 'overdue') };
  const rows = (await db.prepare(`SELECT l.id lid,u.id uid,u.email,u.display_name,i.control_number n,m.title,l.due_date FROM loans l JOIN users u ON u.id=l.user_id JOIN items i ON i.id=l.item_id LEFT JOIN manifestations m ON m.id=i.manifestation_id
    WHERE l.returned_at IS NULL AND u.status='active' AND l.due_date<=?`).bind(addDays(today, 3)).all<any>()).results;
  let notified = 0;
  for (const r of rows) {
    const over = r.due_date < today, name = r.title ?? formatControl(r.n), kind = over ? 'overdue' as const : 'due_soon' as const;
    if (over && weekly && daysBetween(r.due_date, today) % 7 !== 1) continue;
    const m = fillMail(tpl[kind].subject, tpl[kind].body, { name: r.display_name, title: name, number: formatControl(r.n), date: r.due_date, app: env.APP_NAME }, base);
    // 件名は自由に変えられるので、送ったかどうかは ref で見分ける
    const ref = over ? `overdue:${r.lid}:${today}` : `due:${r.lid}:${r.due_date}`;
    if (await db.prepare('SELECT 1 FROM notifications WHERE user_id=? AND (ref=? OR (ref IS NULL AND title=?))').bind(r.uid, ref, m.subject).first()) continue;
    await db.batch([noticeStmt(db, r.uid, { kind: 'due_reminder', title: m.subject, body: noticeText(m.text), link: '/my-library#loans', ref }),
      ...(mail && r.email ? [queueStmt(db, { to: r.email, subject: m.subject, text: m.text, html: m.html }, 'due_reminder')] : [])]);
    notified++;
  }
  return { notified };
}

/** 冊子の追加や取り消しで順番が回った予約を「受取可能」にする */
export async function promoteWaiting(db: D1Database): Promise<void> {
  const rows = (await db.prepare("SELECT DISTINCT r.manifestation_id mid FROM reservations r WHERE r.status='waiting' AND EXISTS (SELECT 1 FROM items i WHERE i.manifestation_id=r.manifestation_id AND i.status='available') LIMIT 20").all<{ mid: string }>()).results;
  for (const r of rows) await promoteReservations(db, r.mid);
}

/** まだ知らせていない「受取可能」の予約を知らせる(経路を問わず1回だけ) */
export async function queueReadyNotices(env: Bindings): Promise<void> {
  const db = env.DB, mail = await hasMailAccount(db);
  const ids = (await db.prepare("UPDATE reservations SET notified_at=datetime('now') WHERE id IN (SELECT id FROM reservations WHERE status='ready' AND notified_at IS NULL LIMIT 20) RETURNING id").all<{ id: string }>()).results;
  if (!ids.length) return;
  const rows = (await db.prepare("SELECT u.id uid,u.email,u.display_name,m.title FROM reservations r JOIN users u ON u.id=r.user_id JOIN manifestations m ON m.id=r.manifestation_id WHERE r.id IN (SELECT value FROM json_each(?)) AND u.status='active'")
    .bind(JSON.stringify(ids.map((x) => x.id))).all<{ uid: string; email: string | null; display_name: string; title: string }>()).results;
  if (!rows.length) return;
  const tpl = await loadTemplate(db, 'reservation_ready'), base = siteUrl(env);
  await db.batch(rows.flatMap((u) => {
    const m = fillMail(tpl.subject, tpl.body, { name: u.display_name, title: u.title, app: env.APP_NAME }, base);
    return [noticeStmt(db, u.uid, { kind: 'reservation_ready', title: m.subject, body: noticeText(m.text), link: '/my-library#reservations' }),
      ...(mail && u.email ? [queueStmt(db, { to: u.email, subject: m.subject, text: m.text, html: m.html }, 'reservation_ready')] : [])];
  }));
}

/** 予約の繰り上げ、受取可能の通知、送信待ちの送信をまとめて行う */
export async function runMailJobs(env: Bindings, limit: number): Promise<void> {
  await promoteWaiting(env.DB);
  await queueReadyNotices(env);
  if (limit > 0) await flushMailQueue(env, limit);
}

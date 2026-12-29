/** 自動で送るメール(返却期限、予約の受取可能)。どれも送信待ちに入れてから送る */
import type { Bindings } from '../env';
import { formatControl } from './control';
import { addDays, jstDate } from './db';
import { promoteReservations } from './circulation';
import { flushMailQueue, hasMailAccount, queueMails, queueStmt } from './mailQueue';

async function already(db: D1Database, to: string, subject: string): Promise<boolean> {
  return !!(await db.prepare('SELECT 1 FROM mail_log WHERE to_address=? AND subject=? LIMIT 1').bind(to, subject).first());
}
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** 返却期限の3日前からのお知らせ(1回)と、期限超過の通知(超過の翌日から週1回)を送信待ちにする */
export async function sendDueNotices(env: Bindings, today = jstDate()): Promise<{ queued: number }> {
  const db = env.DB; if (!(await hasMailAccount(db))) return { queued: 0 };
  const rows = (await db.prepare(`SELECT u.email,u.display_name,i.control_number n,m.title,l.due_date FROM loans l JOIN users u ON u.id=l.user_id JOIN items i ON i.id=l.item_id LEFT JOIN manifestations m ON m.id=i.manifestation_id
    WHERE l.returned_at IS NULL AND u.email IS NOT NULL AND u.email<>'' AND u.status='active' AND l.due_date<=?`).bind(addDays(today, 3)).all<any>()).results;
  let queued = 0;
  for (const r of rows) {
    const over = r.due_date < today, name = r.title ?? formatControl(r.n);
    if (over && daysBetween(r.due_date, today) % 7 !== 1) continue;
    const subject = over ? `【返却期限超過】${name}(${r.due_date}) ${today}` : `【返却期限のお知らせ】${name}(${r.due_date})`;
    if (await already(db, r.email, subject)) continue;
    await queueMails(db, [{ to: r.email, subject, text: `${r.display_name} 様\n\n「${name}」(${formatControl(r.n)})の返却期限は ${r.due_date} です${over ? '(超過しています)。早めにご返却ください' : '。ご確認ください'}。\n` }], 'due_reminder');
    queued++;
  }
  return { queued };
}

/** 冊子の追加や取り消しで順番が回った予約を「受取可能」にする */
export async function promoteWaiting(db: D1Database): Promise<void> {
  const rows = (await db.prepare("SELECT DISTINCT r.manifestation_id mid FROM reservations r WHERE r.status='waiting' AND EXISTS (SELECT 1 FROM items i WHERE i.manifestation_id=r.manifestation_id AND i.status='available') LIMIT 20").all<{ mid: string }>()).results;
  for (const r of rows) await promoteReservations(db, r.mid);
}

/** まだ知らせていない「受取可能」の予約を送信待ちにする(経路を問わず1回だけ) */
export async function queueReadyNotices(env: Bindings): Promise<void> {
  const db = env.DB; if (!(await hasMailAccount(db))) return;
  const ids = (await db.prepare("UPDATE reservations SET notified_at=datetime('now') WHERE id IN (SELECT id FROM reservations WHERE status='ready' AND notified_at IS NULL LIMIT 20) RETURNING id").all<{ id: string }>()).results;
  if (!ids.length) return;
  const rows = (await db.prepare("SELECT u.email,u.display_name,m.title FROM reservations r JOIN users u ON u.id=r.user_id JOIN manifestations m ON m.id=r.manifestation_id WHERE r.id IN (SELECT value FROM json_each(?)) AND u.status='active' AND u.email IS NOT NULL AND u.email<>''")
    .bind(JSON.stringify(ids.map((x) => x.id))).all<{ email: string; display_name: string; title: string }>()).results;
  if (rows.length) await db.batch(rows.map((u) => queueStmt(db, { to: u.email, subject: `【予約資料の受取可能】${u.title}`, text: `${u.display_name} 様\n\nご予約の順番が回ってきました。「${u.title}」をお受け取りいただけます。\n` }, 'reservation_ready')));
}

/** 予約の繰り上げ、受取可能の通知、送信待ちの送信をまとめて行う */
export async function runMailJobs(env: Bindings, limit: number): Promise<void> {
  await promoteWaiting(env.DB);
  await queueReadyNotices(env);
  if (limit > 0) await flushMailQueue(env, limit);
}

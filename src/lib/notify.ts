import type { Bindings } from '../env';
import { sendLogged } from './mail';
import { formatControl } from './control';
import { addDays, jstDate } from './db';

async function already(db: D1Database, to: string, subject: string): Promise<boolean> {
  return !!(await db.prepare("SELECT 1 FROM mail_log WHERE to_address=? AND subject=? AND status='sent' LIMIT 1").bind(to, subject).first());
}
/** 返却期限3日前・期限超過・受取可能の通知(同一件名は重複送信しない)。送信アカウント未設定なら何もしない */
export async function sendDueNotices(env: Bindings): Promise<{ sent: number }> {
  const db = env.DB; if (!(await db.prepare('SELECT 1 FROM mail_accounts LIMIT 1').first())) return { sent: 0 };
  const today = jstDate(), soon = addDays(today, 3); let sent = 0;
  const rows = (await db.prepare(`SELECT u.email,u.display_name,i.control_number n,m.title,l.due_date FROM loans l JOIN users u ON u.id=l.user_id JOIN items i ON i.id=l.item_id LEFT JOIN manifestations m ON m.id=i.manifestation_id
    WHERE l.returned_at IS NULL AND u.email IS NOT NULL AND u.status='active' AND (l.due_date=? OR l.due_date<?)`).bind(soon, today).all<any>()).results;
  for (const r of rows) {
    const over = r.due_date < today;
    const subject = over ? `【返却期限超過】${r.title ?? formatControl(r.n)}(${r.due_date})` : `【返却期限のお知らせ】${r.title ?? formatControl(r.n)}(${r.due_date})`;
    if (over && today.slice(0, 7) === r.due_date.slice(0, 7) && Number(today.slice(8)) % 7 !== Number(r.due_date.slice(8)) % 7) continue; // 超過は週1回
    const subj = over ? subject + ` ${today}` : subject; if (await already(db, r.email, subj)) continue;
    const res = await sendLogged(env, null, { to: [r.email], subject: subj, text: `${r.display_name} 様\n\n「${r.title ?? ''}」(${formatControl(r.n)})の返却期限は ${r.due_date} です${over ? '(超過しています)' : ''}。\nご確認ください。\n` }, 'due_reminder'); if (res.ok) sent++;
  }
  return { sent };
}
export async function notifyReady(env: Bindings, userIds: string[], title: string): Promise<void> {
  if (!userIds.length || !(await env.DB.prepare('SELECT 1 FROM mail_accounts LIMIT 1').first())) return;
  for (const id of userIds) {
    const u = await env.DB.prepare("SELECT email,display_name FROM users WHERE id=? AND status='active'").bind(id).first<{ email: string | null; display_name: string }>();
    if (u?.email) await sendLogged(env, null, { to: [u.email], subject: `【予約資料の受取可能】${title}`, text: `${u.display_name} 様\n\nご予約の「${title}」をお受け取りいただけます。\n` }, 'reservation_ready');
  }
}

import { addDays, audit, getSettingInt, jstDate } from './db';
import { uuid } from './crypto';
import { formatControl } from './control';
import type { SessionUser } from '../env';

export type Result<T = {}> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (error: string) => ({ ok: false as const, error });

export interface ItemView {
  id: string; control_number: number; manifestation_id: string | null; title: string | null; isbn13: string | null; status: string;
  shelf_name: string | null; tier: number | null; loan_user_id: string | null; loan_user_name: string | null; due_date: string | null;
}
export function shelfName(kind: string | null, number: string | null): string | null { return kind == null ? null : `${kind}${number ?? ''}`; }

export async function findItemByControl(db: D1Database, n: number): Promise<ItemView | null> {
  const r = await db.prepare(`SELECT i.id,i.control_number,i.manifestation_id,m.title,m.isbn13,i.status,s.kind sk,s.number sn,i.tier,
      l.user_id loan_user_id,u.display_name loan_user_name,l.due_date
    FROM items i LEFT JOIN manifestations m ON m.id=i.manifestation_id LEFT JOIN shelves s ON s.id=i.shelf_id
    LEFT JOIN loans l ON l.item_id=i.id AND l.returned_at IS NULL LEFT JOIN users u ON u.id=l.user_id WHERE i.control_number=?`).bind(n)
    .first<any>();
  if (!r) return null;
  return { id: r.id, control_number: r.control_number, manifestation_id: r.manifestation_id, title: r.title, isbn13: r.isbn13, status: r.status,
    shelf_name: shelfName(r.sk, r.sn), tier: r.tier, loan_user_id: r.loan_user_id, loan_user_name: r.loan_user_name, due_date: r.due_date };
}

async function availableCount(db: D1Database, manifestationId: string): Promise<number> {
  const r = await db.prepare("SELECT COUNT(*) c FROM items WHERE manifestation_id=? AND status='available'").bind(manifestationId).first<{ c: number }>();
  return r?.c ?? 0;
}
/** 予約キュー上、自分より前にいる人数(自分が未予約なら全員) */
async function queueAhead(db: D1Database, manifestationId: string, userId: string): Promise<number> {
  const q = await db.prepare("SELECT user_id FROM reservations WHERE manifestation_id=? AND status IN ('waiting','ready') ORDER BY CASE status WHEN 'ready' THEN 0 ELSE 1 END, created_at, id").bind(manifestationId).all<{ user_id: string }>();
  const idx = q.results.findIndex((x) => x.user_id === userId);
  return idx >= 0 ? idx : q.results.length;
}

export async function loanItem(db: D1Database, controlNumber: number, userId: string, by: SessionUser): Promise<Result<{ due: string; title: string }>> {
  const it = await findItemByControl(db, controlNumber);
  if (!it) return fail(`${formatControl(controlNumber)} は登録されていません`);
  if (!it.manifestation_id) return fail(`${formatControl(controlNumber)} は書誌が未登録です`);
  if (it.status === 'withdrawn') return fail(`${formatControl(controlNumber)} は除籍済みです`);
  if (it.status === 'on_loan') return fail(`${formatControl(controlNumber)} は貸出中です`);
  const u = await db.prepare("SELECT status FROM users WHERE id=?").bind(userId).first<{ status: string }>();
  if (!u || u.status !== 'active') return fail('この利用者は貸出できません');
  const max = await getSettingInt(db, 'max_loans', 10);
  const cnt = await db.prepare('SELECT COUNT(*) c FROM loans WHERE user_id=? AND returned_at IS NULL').bind(userId).first<{ c: number }>();
  if ((cnt?.c ?? 0) >= max) return fail(`貸出上限(${max}冊)に達しています`);
  const ahead = await queueAhead(db, it.manifestation_id, userId);
  const avail = await availableCount(db, it.manifestation_id);
  if (ahead >= avail) return fail('他の利用者の予約があるため貸出できません');
  const days = await getSettingInt(db, 'loan_days', 14);
  const due = addDays(jstDate(), days), lid = uuid();
  // 未返却の一意制約 + 条件付きINSERTで二重貸出を排除し、同一トランザクションで状態更新
  const res = await db.batch([
    db.prepare("INSERT INTO loans(id,item_id,user_id,due_date,processed_by) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM items WHERE id=? AND status='available')").bind(lid, it.id, userId, due, by.id, it.id),
    db.prepare("UPDATE items SET status='on_loan' WHERE id=? AND status='available' AND EXISTS (SELECT 1 FROM loans WHERE id=?)").bind(it.id, lid),
    db.prepare("UPDATE reservations SET status='fulfilled' WHERE manifestation_id=? AND user_id=? AND status IN ('waiting','ready') AND EXISTS (SELECT 1 FROM loans WHERE id=?)").bind(it.manifestation_id, userId, lid),
  ]).catch(() => null);
  if (!res || res[0].meta.changes !== 1) return fail(`${formatControl(controlNumber)} は他の操作により貸出できませんでした`);
  await audit(db, by, 'loan', it.id, { user: userId, due });
  return { ok: true, due, title: it.title ?? '' };
}

/** 返却。返却後、予約待ちを自動で「受取可能」に繰り上げ */
export async function returnItem(db: D1Database, controlNumber: number, by: SessionUser): Promise<Result<{ title: string; readyFor: string[] }>> {
  const it = await findItemByControl(db, controlNumber);
  if (!it) return fail(`${formatControl(controlNumber)} は登録されていません`);
  if (it.status !== 'on_loan') return fail(`${formatControl(controlNumber)} は貸出中ではありません`);
  const res = await db.batch([
    db.prepare("UPDATE loans SET returned_at=datetime('now') WHERE item_id=? AND returned_at IS NULL").bind(it.id),
    db.prepare("UPDATE items SET status='available' WHERE id=? AND status='on_loan' AND NOT EXISTS (SELECT 1 FROM loans WHERE item_id=? AND returned_at IS NULL)").bind(it.id, it.id),
  ]);
  if (res[0].meta.changes !== 1) return fail(`${formatControl(controlNumber)} は既に返却済みです`);
  await audit(db, by, 'return', it.id);
  const readyFor = it.manifestation_id ? await promoteReservations(db, it.manifestation_id) : [];
  return { ok: true, title: it.title ?? '', readyFor };
}

/** 利用可能冊数に応じて待ち→受取可能へ。受取可能になった利用者IDを返す */
export async function promoteReservations(db: D1Database, manifestationId: string): Promise<string[]> {
  const avail = await availableCount(db, manifestationId);
  const ready = await db.prepare("SELECT COUNT(*) c FROM reservations WHERE manifestation_id=? AND status='ready'").bind(manifestationId).first<{ c: number }>();
  const slots = avail - (ready?.c ?? 0);
  if (slots <= 0) return [];
  const w = await db.prepare("SELECT id,user_id FROM reservations WHERE manifestation_id=? AND status='waiting' ORDER BY created_at,id LIMIT ?").bind(manifestationId, slots).all<{ id: string; user_id: string }>();
  if (!w.results.length) return [];
  await db.batch(w.results.map((r) => db.prepare("UPDATE reservations SET status='ready', ready_at=datetime('now') WHERE id=? AND status='waiting'").bind(r.id)));
  return w.results.map((r) => r.user_id);
}

export async function renewItem(db: D1Database, controlNumber: number, by: SessionUser, onlyUserId?: string): Promise<Result<{ due: string; title: string }>> {
  const it = await findItemByControl(db, controlNumber);
  if (!it) return fail(`${formatControl(controlNumber)} は登録されていません`);
  const loan = await db.prepare('SELECT id,user_id,due_date,renewals FROM loans WHERE item_id=? AND returned_at IS NULL').bind(it.id).first<{ id: string; user_id: string; due_date: string; renewals: number }>();
  if (!loan) return fail(`${formatControl(controlNumber)} は貸出中ではありません`);
  if (onlyUserId && loan.user_id !== onlyUserId) return fail('他の利用者の貸出は延長できません');
  const maxR = await getSettingInt(db, 'max_renewals', 2);
  if (loan.renewals >= maxR) return fail(`延長は${maxR}回までです`);
  if (it.manifestation_id) {
    const w = await db.prepare("SELECT COUNT(*) c FROM reservations WHERE manifestation_id=? AND status IN ('waiting','ready') AND user_id<>?").bind(it.manifestation_id, loan.user_id).first<{ c: number }>();
    if ((w?.c ?? 0) > 0) return fail('予約が入っているため延長できません');
  }
  const days = await getSettingInt(db, 'renew_days', 14);
  const base = loan.due_date > jstDate() ? loan.due_date : jstDate();
  const due = addDays(base, days);
  const r = await db.prepare('UPDATE loans SET due_date=?, renewals=renewals+1 WHERE id=? AND returned_at IS NULL AND renewals=?').bind(due, loan.id, loan.renewals).run();
  if (r.meta.changes !== 1) return fail('他の操作と競合しました。もう一度お試しください');
  await audit(db, by, 'renew', it.id, { due });
  return { ok: true, due, title: it.title ?? '' };
}

export async function reserve(db: D1Database, manifestationId: string, userId: string): Promise<Result> {
  const m = await db.prepare('SELECT id FROM manifestations WHERE id=?').bind(manifestationId).first();
  if (!m) return fail('書誌が見つかりません');
  const items = await db.prepare("SELECT COUNT(*) c, SUM(status='available') a FROM items WHERE manifestation_id=? AND status<>'withdrawn'").bind(manifestationId).first<{ c: number; a: number | null }>();
  if (!items || items.c === 0) return fail('所蔵がないため予約できません');
  const mine = await db.prepare("SELECT 1 FROM loans l JOIN items i ON i.id=l.item_id WHERE i.manifestation_id=? AND l.user_id=? AND l.returned_at IS NULL").bind(manifestationId, userId).first();
  if (mine) return fail('この本は既に借りています');
  if ((items.a ?? 0) > 0 && (await queueAhead(db, manifestationId, userId)) < (items.a ?? 0)) return fail('貸出可能な所蔵があります。図書室でお借りください');
  try { await db.prepare('INSERT INTO reservations(id,manifestation_id,user_id) VALUES(?,?,?)').bind(uuid(), manifestationId, userId).run(); }
  catch { return fail('既に予約済みです'); }
  return { ok: true };
}
export async function cancelReservation(db: D1Database, id: string, userId: string, isAdmin: boolean): Promise<Result> {
  const r = await db.prepare("SELECT manifestation_id,user_id,status FROM reservations WHERE id=?").bind(id).first<{ manifestation_id: string; user_id: string; status: string }>();
  if (!r || (!isAdmin && r.user_id !== userId)) return fail('予約が見つかりません');
  if (r.status !== 'waiting' && r.status !== 'ready') return fail('この予約は取り消せません');
  await db.prepare("UPDATE reservations SET status='canceled' WHERE id=? AND status IN ('waiting','ready')").bind(id).run();
  if (r.status === 'ready') await promoteReservations(db, r.manifestation_id);
  return { ok: true };
}

/** 登録ミスの取り消し(除籍と違い、登録そのものを無かったことにする) */
type Res = { ok: true; title: string; bookDeleted: boolean; mid: string | null } | { ok: false; error: string };

/** 冊子を未登録のしおりに戻す SQL(貸出中のものは対象外) */
const UNLINK = "UPDATE items SET manifestation_id=NULL, shelf_id=NULL, tier=NULL, call_number=NULL, note=NULL, status='available', withdrawn_at=NULL";

/** 1冊の登録を取り消す。その本の最後の1冊なら書誌も消す(気になった本に入っていれば残す) */
export async function removeCopy(db: D1Database, control: number): Promise<Res> {
  const it = await db.prepare('SELECT i.id,i.status,i.manifestation_id mid,m.title FROM items i LEFT JOIN manifestations m ON m.id=i.manifestation_id WHERE i.control_number=?').bind(control).first<{ id: string; status: string; mid: string | null; title: string | null }>();
  if (!it) return { ok: false, error: '資料が見つかりません' };
  if (!it.mid) return { ok: false, error: 'この番号には本が登録されていません' };
  if (it.status === 'on_loan') return { ok: false, error: '貸出中の資料は取り消せません。先に返却してください' };
  const none = 'NOT EXISTS (SELECT 1 FROM items WHERE manifestation_id=?)';
  await db.batch([
    db.prepare('DELETE FROM loans WHERE item_id=? AND returned_at IS NOT NULL').bind(it.id),
    db.prepare(`${UNLINK} WHERE id=? AND status<>'on_loan'`).bind(it.id),
    db.prepare(`DELETE FROM reservations WHERE manifestation_id=? AND ${none}`).bind(it.mid, it.mid),
    db.prepare(`DELETE FROM manifestations WHERE id=? AND ${none} AND NOT EXISTS (SELECT 1 FROM wishlist WHERE manifestation_id=?)`).bind(it.mid, it.mid, it.mid),
  ]);
  const left = await db.prepare('SELECT 1 FROM manifestations WHERE id=?').bind(it.mid).first();
  return { ok: true, title: it.title ?? '', bookDeleted: !left, mid: it.mid };
}

/** 本の登録を全部消す。冊子は未登録のしおりに戻り、予約・気になった本・貸出履歴も消える */
export async function removeBook(db: D1Database, mid: string): Promise<Res> {
  const m = await db.prepare('SELECT title FROM manifestations WHERE id=?').bind(mid).first<{ title: string }>();
  if (!m) return { ok: false, error: '本が見つかりません' };
  if (await db.prepare("SELECT 1 FROM items WHERE manifestation_id=? AND status='on_loan'").bind(mid).first()) return { ok: false, error: '貸出中の冊子があるため削除できません。先に返却してください' };
  // 途中で貸し出されていた場合は、最後の削除が参照制約で失敗して全体が取り消される
  await db.batch([
    db.prepare('DELETE FROM loans WHERE returned_at IS NOT NULL AND item_id IN (SELECT id FROM items WHERE manifestation_id=?)').bind(mid),
    db.prepare(`${UNLINK} WHERE manifestation_id=? AND status<>'on_loan'`).bind(mid),
    db.prepare('DELETE FROM reservations WHERE manifestation_id=?').bind(mid),
    db.prepare('DELETE FROM wishlist WHERE manifestation_id=?').bind(mid),
    db.prepare('DELETE FROM manifestations WHERE id=?').bind(mid),
  ]);
  return { ok: true, title: m.title, bookDeleted: true, mid };
}

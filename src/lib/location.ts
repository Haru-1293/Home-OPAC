/** 所蔵場所(棚・段)の変更。値は「棚ID:段」、未割り当ては 'none' */
import { audit } from './db';
import { formatControl } from './control';
import type { SessionUser } from '../env';

export interface ShelfOption { id: string; kind: string; number: string; tiers: number }
export async function activeShelves(db: D1Database): Promise<ShelfOption[]> {
  return (await db.prepare('SELECT id,kind,number,tiers FROM shelves WHERE active=1 ORDER BY kind,number').all<ShelfOption>()).results;
}

export async function setLocation(db: D1Database, controls: number[], location: string, by: SessionUser):
  Promise<{ ok: false; error: string } | { ok: true; label: string; results: { control: string; ok: boolean; error?: string }[] }> {
  let shelfId: string | null = null, tier: number | null = null, label = '未割り当て';
  if (location !== 'none') {
    const [id, t] = String(location).split(':');
    const sh = await db.prepare('SELECT id,kind,number,tiers,active FROM shelves WHERE id=?').bind(id ?? '').first<ShelfOption & { active: number }>();
    if (!sh || !sh.active) return { ok: false, error: '棚が存在しないか無効です' };
    tier = Number(t);
    if (!Number.isInteger(tier) || tier < 1 || tier > sh.tiers) return { ok: false, error: `段は1〜${sh.tiers}の範囲で選択してください` };
    shelfId = sh.id; label = `${sh.kind}${sh.number}・${tier}段`;
  }
  const results: { control: string; ok: boolean; error?: string }[] = [];
  for (const n of controls) {
    const control = formatControl(n);
    const it = await db.prepare('SELECT id,status FROM items WHERE control_number=?').bind(n).first<{ id: string; status: string }>();
    if (!it) { results.push({ control, ok: false, error: '登録されていません' }); continue; }
    if (it.status === 'withdrawn') { results.push({ control, ok: false, error: '除籍済みです' }); continue; }
    await db.prepare('UPDATE items SET shelf_id=?, tier=? WHERE id=?').bind(shelfId, tier, it.id).run();
    await audit(db, by, 'relocate', it.id, { shelf: shelfId, tier });
    results.push({ control, ok: true });
  }
  return { ok: true, label, results };
}

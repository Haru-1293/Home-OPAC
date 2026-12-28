/** 書影のキャッシュ期間(管理画面の「設定」で変更)。サーバー側のキャッシュとブラウザの保存の両方に使う */
import { getSetting, setSetting } from './db';

export const COVER_UNITS = [['m', '分', 60], ['h', '時間', 3600], ['d', '日', 86400]] as const;
export type CoverUnit = (typeof COVER_UNITS)[number][0];
export const COVER_TTL_MAX = 365 * 86400;
const DEFAULT = { value: 1, unit: 'd' as CoverUnit };

/** 入力値が正しければ秒数、そうでなければ null(1分〜365日) */
export function coverSeconds(value: string, unit: string): number | null {
  const u = COVER_UNITS.find(([k]) => k === unit);
  if (!u || !/^\d{1,6}$/.test(value)) return null;
  const sec = Number(value) * u[2];
  return sec >= 60 && sec <= COVER_TTL_MAX ? sec : null;
}
export async function getCoverCache(db: D1Database): Promise<{ value: number; unit: CoverUnit; seconds: number }> {
  const [value = '', unit = ''] = (await getSetting(db, 'cover_cache', '')).split(':');
  const seconds = coverSeconds(value, unit);
  return seconds ? { value: Number(value), unit: unit as CoverUnit, seconds } : { ...DEFAULT, seconds: 86400 };
}
export const setCoverCache = (db: D1Database, value: string, unit: string) => setSetting(db, 'cover_cache', `${Number(value)}:${unit}`);

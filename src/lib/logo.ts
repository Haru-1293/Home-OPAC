/**
 * サイトロゴ(ヘッダー・タブのアイコン・ホーム画面のアイコン)。管理画面の「設定」で差し替える。
 * 版の番号(site_logo_v)をURLに付けるので、ブラウザは長く保存でき、差し替えはすぐ反映される。
 */
import { getSetting, setSetting } from './db';
import { b64url, fromB64url } from './crypto';

export const LOGO_MAX_BYTES = 600_000;
const DEFAULT_URL = '/icons/icon.svg';
// サイト全体で1つの値なので、ページの描画(Layout)に渡すためにモジュールに持つ。読み込みのたびに更新する
let version = '';
export const hasCustomLogo = () => !!version;
export const logoUrl = () => (version ? `/logo?v=${version}` : DEFAULT_URL);
export async function refreshLogo(db: D1Database): Promise<void> { version = await getSetting(db, 'site_logo_v', ''); }

/** ホーム画面のアイコンにも使うため、正方形(192〜1024px)のPNGだけを受け付ける */
export function isSquarePng(b: Uint8Array): boolean {
  if (b.length < 33 || [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].some((x, i) => b[i] !== x)) return false;
  const v = new DataView(b.buffer, b.byteOffset), w = v.getUint32(16), h = v.getUint32(20);
  return w === h && w >= 192 && w <= 1024;
}
export async function saveLogo(db: D1Database, png: Uint8Array | null): Promise<void> {
  await setSetting(db, 'site_logo', png ? b64url(png) : '');
  await setSetting(db, 'site_logo_v', png ? String(Date.now()) : '');
  await refreshLogo(db);
}
export async function readLogo(db: D1Database): Promise<Uint8Array | null> {
  const data = await getSetting(db, 'site_logo', '');
  return data ? fromB64url(data) : null;
}

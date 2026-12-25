/** 日本十進分類法 新訂9版(日本図書館協会、CC BY)。名称データは scripts/build-ndc.mjs で作る */
import data from './ndc9.json';

// キーは点を除いた番号(913.6 → 9136)
const NAMES: Record<string, string> = data;
const CODES = Object.keys(NAMES);

export const NDC_LABELS = Array.from({ length: 10 }, (_, i) => NAMES[String(i)]!);

/** 入力や保存値を「913.68」の形にそろえる(数字以外は無視) */
export function normalizeNdc(s: string): string {
  const d = String(s ?? '').replace(/[^0-9]/g, '').slice(0, 9);
  return d.length > 3 ? d.slice(0, 3) + '.' + d.slice(3) : d;
}

export interface NdcNode { code: string; no: string; label: string }
/** 階層の1段。code は検索の前方一致に使う値、no は表示する番号(9 → 900、91 → 910) */
export function ndcNode(code: string): NdcNode {
  const c = normalizeNdc(code);
  return { code: c, no: c.length === 1 ? c + '00' : c.length === 2 ? c + '0' : c, label: NAMES[c.replace('.', '')] ?? '' };
}
/** 類 → 綱 → 3桁 → 小数点以下を1桁ずつ */
export function ndcPath(code: string): NdcNode[] {
  const d = normalizeNdc(code).replace('.', '');
  return Array.from(d, (_, i) => ndcNode(d.slice(0, i + 1)));
}
/** 1段下の分類。分類表にあるものと、蔵書にあるもの */
export function ndcChildren(at: string, held: string[]): (NdcNode & { count: number })[] {
  const base = normalizeNdc(at).replace('.', ''), n = base.length;
  const digits = held.map((h) => normalizeNdc(h).replace('.', '')).filter((h) => h.startsWith(base) && h.length > n);
  const known = new Set(CODES.filter((k) => k.length > n && k.startsWith(base)).map((k) => k[n]));
  return Array.from({ length: 10 }, (_, i) => String(i))
    .map((d) => ({ ...ndcNode(base + d), count: digits.filter((h) => h[n] === d).length, known: known.has(d) }))
    .filter((x) => x.known || x.count > 0)
    .map(({ known: _, ...x }) => x);
}

// デザイン確認用のサンプルデータ。DESIGN_PREVIEW=1 のプレビュー環境でのみ使われる(本番では使われない)
export interface BookCard { id: string; title: string; authors: string; publisher: string; avail: number; total: number; cover: string }
export interface LoanRow { control: string; title: string; due: string; overdue: boolean; cover: string }

const SPINE_COLORS = ['#2f3e5c', '#8c3b2f', '#b78a3d', '#5b6b3a', '#3d4a52', '#6b4f6e', '#2e6b64', '#7a6a4f', '#a14d5a', '#3a5a7a'];
export const hash = (s: string) => { let h = 2166136261; for (const c of s) { h ^= c.codePointAt(0)!; h = Math.imul(h, 16777619); } return h >>> 0; };
export const spineColor = (s: string) => SPINE_COLORS[hash(s) % SPINE_COLORS.length];

/** 書影の代わりに使う生成表紙(data URI) */
export function coverDataUri(title: string, author = ''): string {
  const bg = spineColor(title), t = [...title].slice(0, 12);
  const col1 = t.slice(0, 6).join(''), col2 = t.slice(6).join('');
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 170"><rect width="120" height="170" fill="${bg}"/><rect x="7" y="7" width="106" height="156" fill="none" stroke="#ffffff55" stroke-width="1"/>` +
    `<text x="${col2 ? 74 : 60}" y="26" font-family="serif" font-size="17" fill="#fff" style="writing-mode:vertical-rl;letter-spacing:2px">${esc(col1)}</text>` +
    (col2 ? `<text x="48" y="26" font-family="serif" font-size="17" fill="#fff" style="writing-mode:vertical-rl;letter-spacing:2px">${esc(col2)}</text>` : '') +
    `<text x="60" y="158" text-anchor="middle" font-family="sans-serif" font-size="8" fill="#ffffffcc">${esc(author.slice(0, 10))}</text></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
const B = (id: string, title: string, authors: string, avail: number, total = 1): BookCard => ({ id, title, authors, publisher: '', avail, total, cover: coverDataUri(title, authors) });
export const DEMO_BOOKS: BookCard[] = [
  B('d1', '吾輩は猫である', '夏目漱石', 1, 2), B('d2', 'こころ', '夏目漱石', 0), B('d3', '銀河鉄道の夜', '宮沢賢治', 1), B('d4', '羅生門・鼻', '芥川龍之介', 1),
  B('d5', '人間失格', '太宰治', 0), B('d6', '雪国', '川端康成', 1), B('d7', '山月記', '中島敦', 1), B('d8', '檸檬', '梶井基次郎', 1),
  B('d9', '方丈記', '鴨長明', 1), B('d10', '学問のすすめ', '福沢諭吉', 1), B('d11', '星の王子さま', 'サン＝テグジュペリ', 0, 2), B('d12', '坊っちゃん', '夏目漱石', 1),
];
export const DEMO_LOANS: LoanRow[] = [
  { control: 'B000001', title: '吾輩は猫である', due: '2027-01-04', overdue: false, cover: coverDataUri('吾輩は猫である', '夏目漱石') },
  { control: 'B000004', title: 'こころ', due: '2026-12-18', overdue: true, cover: coverDataUri('こころ', '夏目漱石') },
];
export const DEMO_NDC = [12, 8, 21, 17, 9, 6, 4, 15, 7, 96];

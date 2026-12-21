/** ISBN-10/13 の検証・正規化 */
export function cleanIsbn(raw: string): string {
  return raw.replace(/[\s\-‐‑–—ー]/g, '').replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0xfee0)).toUpperCase();
}
export function isValidIsbn10(s: string): boolean {
  if (!/^\d{9}[\dX]$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (10 - i) * (s[i] === 'X' ? 10 : Number(s[i]));
  return sum % 11 === 0;
}
export function isbn13CheckDigit(first12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}
export function isValidIsbn13(s: string): boolean {
  return /^\d{13}$/.test(s) && isbn13CheckDigit(s.slice(0, 12)) === Number(s[12]) && /^97[89]/.test(s);
}
export function isbn10to13(s10: string): string {
  const base = '978' + s10.slice(0, 9);
  return base + isbn13CheckDigit(base);
}
/** 正規化して ISBN-13 を返す。不正なら null */
export function normalizeIsbn(raw: string): string | null {
  const s = cleanIsbn(raw);
  if (s.length === 10 && isValidIsbn10(s)) return isbn10to13(s);
  if (s.length === 13 && isValidIsbn13(s)) return s;
  return null;
}
export function looksLikeIsbn(raw: string): boolean {
  const s = cleanIsbn(raw);
  return /^\d{9}[\dX]$/.test(s) || /^\d{13}$/.test(s);
}

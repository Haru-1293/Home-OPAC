/** 管理番号 B000001 <-> 数値 1。バーコード内は数値部6桁(000001)を符号化 */
export const CONTROL_DIGITS = 6;
export function formatControl(n: number): string {
  return 'B' + String(n).padStart(CONTROL_DIGITS, '0');
}
/** "B000001" / "b000001" / "000001" / "1" を数値へ。不正なら null */
export function parseControl(raw: string): number | null {
  const s = raw.trim().replace(/[Ａ-Ｚａ-ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const m = /^[Bb]?(\d{1,9})$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 ? n : null;
}
export function controlDigits(n: number): string {
  return String(n).padStart(CONTROL_DIGITS, '0');
}

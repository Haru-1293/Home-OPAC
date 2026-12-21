/** Code 128 エンコーダ(B/C自動切替)。SVG出力付き */
const PATTERNS = [
'212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212','112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131','311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321','112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121','313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111','314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114','122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212','124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113','114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112'];
const START_B = 104, START_C = 105, CODE_C = 99, CODE_B = 100, STOP = 106;

/** コード値列を返す(チェックサム・STOP含む) */
export function encode128(text: string): number[] {
  for (const ch of text) { const c = ch.charCodeAt(0); if (c < 32 || c > 126) throw new Error('Code128: 使用できない文字です'); }
  const codes: number[] = [];
  let mode: 'B' | 'C';
  const startsWithDigits = /^\d{4,}/.test(text) || /^\d{2}$/.test(text);
  let i = 0;
  if (startsWithDigits) { mode = 'C'; codes.push(START_C); } else { mode = 'B'; codes.push(START_B); }
  while (i < text.length) {
    if (mode === 'C') {
      if (/^\d{2}/.test(text.slice(i))) { codes.push(Number(text.slice(i, i + 2))); i += 2; }
      else { codes.push(CODE_B); mode = 'B'; }
    } else {
      // 残りが4桁以上の連続数字ならCへ切替
      const m = /^\d+/.exec(text.slice(i));
      if (m && m[0].length >= 4 && (m[0].length % 2 === 0 || m[0].length >= 5)) {
        // 奇数桁なら先頭1桁をBで出力してからC
        if (m[0].length % 2 === 1) { codes.push(text.charCodeAt(i) - 32); i += 1; }
        codes.push(CODE_C); mode = 'C';
      } else { codes.push(text.charCodeAt(i) - 32); i += 1; }
    }
  }
  let sum = codes[0];
  for (let k = 1; k < codes.length; k++) sum += codes[k] * k;
  codes.push(sum % 103, STOP);
  return codes;
}
/** コード値列をデコード(テスト・検証用) */
export function decode128(codes: number[]): string {
  let mode: 'B' | 'C' = codes[0] === START_C ? 'C' : 'B';
  let out = '';
  for (let k = 1; k < codes.length - 2; k++) {
    const c = codes[k];
    if (mode === 'C') { if (c === CODE_B) mode = 'B'; else out += String(c).padStart(2, '0'); }
    else { if (c === CODE_C) mode = 'C'; else out += String.fromCharCode(c + 32); }
  }
  return out;
}
export function modules128(text: string): number[] {
  const out: number[] = [];
  for (const c of encode128(text)) for (const ch of PATTERNS[c]) out.push(Number(ch));
  return out;
}
/** SVG文字列(静穏領域10モジュール付き) */
export function code128Svg(text: string, opts: { height?: number; module?: number; label?: boolean } = {}): string {
  const mw = opts.module ?? 2, h = opts.height ?? 60, quiet = 10;
  const widths = modules128(text);
  const total = widths.reduce((a, b) => a + b, 0) + quiet * 2;
  let x = quiet, bar = true, rects = '';
  for (const w of widths) { if (bar) rects += `<rect x="${x * mw}" y="0" width="${w * mw}" height="${h}"/>`; x += w; bar = !bar; }
  const labelH = opts.label ? 14 : 0;
  const esc = text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total * mw} ${h + labelH}" width="${total * mw}" height="${h + labelH}" role="img" aria-label="Code 128 ${esc}"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g>${opts.label ? `<text x="50%" y="${h + 11}" text-anchor="middle" font-family="monospace" font-size="11">${esc}</text>` : ''}</svg>`;
}
/** 操作コマンド(Code128のみ) */
export const COMMANDS = ['CMD-LOAN', 'CMD-RETURN', 'CMD-RENEW', 'CMD-CONFIRM', 'CMD-CANCEL'] as const;

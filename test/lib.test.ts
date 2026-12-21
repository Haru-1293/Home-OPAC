import { describe, it, expect } from 'vitest';
import { normalizeIsbn, isValidIsbn10, isValidIsbn13, cleanIsbn } from '../src/lib/isbn';
import { encode128, decode128 } from '../src/lib/code128';
import { parseControl, formatControl, controlDigits } from '../src/lib/control';
import { parseCsv } from '../src/lib/csv';
import { encryptJson, decryptJson, sha256Hex, timingSafeEqual } from '../src/lib/crypto';

describe('isbn', () => {
  it('ISBN-10 -> 13', () => { expect(normalizeIsbn('4-00-310101-4')).toBe('9784003101018'); });
  it('ISBN-13 検証', () => { expect(isValidIsbn13('9784003101018')).toBe(true); expect(isValidIsbn13('9784003101019')).toBe(false); });
  it('ISBN-10 X', () => { expect(isValidIsbn10('080442957X')).toBe(true); });
  it('全角・ハイフン', () => { expect(cleanIsbn('９７８-４-００３-１０１０１-８')).toBe('9784003101018'); expect(normalizeIsbn('９７８-４-００３-１０１０１-８')).toBe('9784003101018'); });
  it('不正は null', () => { expect(normalizeIsbn('123')).toBeNull(); expect(normalizeIsbn('9784003101019')).toBeNull(); });
});
describe('code128', () => {
  it('数値部はCで符号化しチェックサム検証', () => {
    const c = encode128('000001');
    expect(c[0]).toBe(105); expect(c.length).toBe(1 + 3 + 2);
    expect(decode128(c)).toBe('000001');
  });
  it('チェックサム手計算(スタートB): PJJ123C=879 mod 103=55', () => { expect(encode128('PJJ123C').slice(-2)[0]).toBe(55); });
  it('コマンド文字列(B)', () => { expect(decode128(encode128('CMD-LOAN'))).toBe('CMD-LOAN'); });
  it('混在往復', () => { for (const s of ['B000001', 'ABC1234567', 'A12345', '12345', '123456789']) expect(decode128(encode128(s))).toBe(s); });
  it('不正文字', () => { expect(() => encode128('あ')).toThrow(); });
});
describe('control', () => {
  it('整形/解析', () => { expect(formatControl(1)).toBe('B000001'); expect(parseControl('b000012')).toBe(12); expect(parseControl('000001')).toBe(1); expect(parseControl('x')).toBeNull(); expect(parseControl('B000000')).toBeNull(); expect(controlDigits(7)).toBe('000007'); });
});
describe('csv', () => {
  it('引用符/改行/BOM', () => {
    const r = parseCsv('\ufeff管理番号,ISBN\r\nB000001,"978-4-00-310101-8"\nB000002,"a,""b""\nc"\n');
    expect(r).toEqual([['管理番号', 'ISBN'], ['B000001', '978-4-00-310101-8'], ['B000002', 'a,"b"\nc']]);
  });
});
describe('crypto', () => {
  it('AES-GCM 往復と改ざん検知', async () => {
    const p = await encryptJson('k', { a: 1 });
    expect(await decryptJson('k', p)).toEqual({ a: 1 });
    await expect(decryptJson('other', p)).rejects.toThrow();
  });
  it('sha256/timingSafeEqual', async () => { expect((await sha256Hex('a')).length).toBe(64); expect(timingSafeEqual('ab', 'ab')).toBe(true); expect(timingSafeEqual('ab', 'ac')).toBe(false); });
});

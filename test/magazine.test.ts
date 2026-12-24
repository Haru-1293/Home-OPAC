import { describe, it, expect } from 'vitest';
import { parseMagazineJan, upsertMagazineIssue } from '../src/lib/magazine';
import { isbn13CheckDigit } from '../src/lib/isbn';
import { makeDb } from './d1shim';

const jan = (s12: string) => s12 + isbn13CheckDigit(s12);
const now = new Date('2026-12-24T00:00:00Z');

describe('雑誌JAN', () => {
  it('月刊誌: 年・月・雑誌コードを取り出す', () => {
    expect(parseMagazineJan(jan('491209971016'), now)).toMatchObject({ key: '09971', label: '2026年1月号', pubDate: '2026-01' });
  });
  it('価格の5桁付きでも読める', () => expect(parseMagazineJan(jan('491209971016') + '00800', now)?.key).toBe('09971'));
  it('増刊は本誌と同じ雑誌', () => expect(parseMagazineJan(jan('491209972016'), now)).toMatchObject({ key: '09971', label: '2026年1月号 増刊' }));
  it('週刊誌は週が違っても同じ雑誌', () => {
    const a = parseMagazineJan(jan('491229931126'), now)!, b = parseMagazineJan(jan('491229932126'), now)!;
    expect(a.key).toBe(b.key);
    expect(b.label).toBe('2026年12月 第2週号');
  });
  it('旧形式は直近の年とみなす', () => expect(parseMagazineJan(jan('491009971125'), now)?.label).toBe('2025年12月号'));
  it('書籍や壊れた番号は雑誌ではない', () => {
    expect(parseMagazineJan('9784003101018', now)).toBeNull();
    const ok = jan('491209971016');
    expect(parseMagazineJan(ok.slice(0, 12) + ((Number(ok[12]) + 1) % 10), now)).toBeNull();
  });
  it('誌名は1回登録すれば次の号に使われる', async () => {
    const { db } = makeDb();
    const jan1 = parseMagazineJan(jan('491209971016'), now)!, jan2 = parseMagazineJan(jan('491209971026'), now)!;
    expect(await upsertMagazineIssue(db, jan1, '')).toBeNull();
    expect((await upsertMagazineIssue(db, jan1, 'テスト誌'))?.title).toBe('テスト誌 2026年1月号');
    expect((await upsertMagazineIssue(db, jan2, ''))?.title).toBe('テスト誌 2026年2月号');
  });
});

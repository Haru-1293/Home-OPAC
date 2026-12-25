import { describe, it, expect } from 'vitest';
import { normalizeNdc, ndcPath, ndcChildren } from '../src/lib/ndc';

describe('日本十進分類法', () => {
  it('番号の形をそろえる', () => {
    expect(normalizeNdc('9136')).toBe('913.6');
    expect(normalizeNdc('NDC 913.68')).toBe('913.68');
    expect(normalizeNdc('007')).toBe('007');
  });
  it('階層は1桁ずつ', () => {
    expect(ndcPath('913.6').map((n) => [n.code, n.no, n.label])).toEqual([['9', '900', '文学'], ['91', '910', '日本文学'], ['913', '913', '小説．物語'], ['913.6', '913.6', '近代：明治以後']]);
  });
  it('下の階層は分類表と蔵書から', () => {
    const held = ['913.6', '913.68', '910.2', '007.64'];
    expect(ndcChildren('', held)).toHaveLength(10);
    expect(ndcChildren('9', held)[1]).toMatchObject({ code: '91', label: '日本文学', count: 3 });
    expect(ndcChildren('913', held).find((n) => n.code === '913.6')).toMatchObject({ label: '近代：明治以後', count: 2 });
    expect(ndcChildren('913.6', held)).toMatchObject([{ code: '913.68', label: '複数作家の作品集', count: 1 }]);
    // 分類表にない番号でも、蔵書にあれば選べる
    expect(ndcChildren('913.68', ['913.689999'])).toMatchObject([{ code: '913.689', count: 1 }]);
  });
  it('小数点以下が2桁以上の分類にもたどれる', () => {
    expect(ndcPath('007.64').at(-1)).toMatchObject({ code: '007.64', label: 'コンピュータ プログラミング' });
  });
});

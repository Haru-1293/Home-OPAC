import { describe, it, expect } from 'vitest';
import { normalizeNdc, ndcPath, ndcChildren } from '../src/lib/ndc';

describe('日本十進分類法', () => {
  it('番号の形をそろえる', () => {
    expect(normalizeNdc('9136')).toBe('913.6');
    expect(normalizeNdc('NDC 913.68')).toBe('913.68');
    expect(normalizeNdc('007')).toBe('007');
  });
  it('階層は1桁ずつ', () => {
    expect(ndcPath('913.6').map((n) => [n.code, n.no, n.label])).toEqual([['9', '900', '文学'], ['91', '910', '日本文学'], ['913', '913', ''], ['913.6', '913.6', '']]);
  });
  it('類・綱は全部、その下は蔵書にあるものだけ', () => {
    const held = ['913.6', '913.68', '910.2', '007.64'];
    expect(ndcChildren('', held)).toHaveLength(10);
    expect(ndcChildren('9', held)[1]).toMatchObject({ code: '91', count: 3 });
    expect(ndcChildren('91', held).map((n) => [n.code, n.count])).toEqual([['910', 1], ['913', 2]]);
    expect(ndcChildren('913', held)).toMatchObject([{ code: '913.6', count: 2 }]);
    expect(ndcChildren('913.68', held)).toEqual([]);
  });
});

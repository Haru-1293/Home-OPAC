import { describe, it, expect } from 'vitest';
import { parseQuery, buildSearch, splitAuthors } from '../src/lib/search';
import { makeDb } from './d1shim';

const setup = async () => {
  const { db } = makeDb();
  const add = async (id: string, title: string, authors: string, publisher: string, pub: string, n: number) => {
    await db.prepare('INSERT INTO manifestations(id,title,authors,publisher,pub_date) VALUES(?,?,?,?,?)').bind(id, title, authors, publisher, pub).run();
    await db.prepare('INSERT INTO items(id,control_number,manifestation_id) VALUES(?,?,?)').bind('i' + id, n, id).run();
  };
  await add('a', 'こころ', '夏目, 漱石, 1867-1916', '岩波書店', '2026.2', 1);
  await add('b', '羅生門', '芥川龍之介／著', '新潮社', '2026-11-05', 2);
  await add('c', '雪国', '川端 康成', '角川書店', '[2001]', 3);
  await add('d', '日付なし', '', 'とても長い名前の出版社株式会社インターナショナル', '', 4);
  return async (qs: string) => {
    const s = buildSearch(parseQuery(new URL('http://x/catalog?' + qs)));
    return (await db.prepare(`SELECT m.id FROM manifestations m WHERE ${s.where} ORDER BY ${s.order}`).bind(...s.binds).all<{ id: string }>()).results.map((r) => r.id).join('');
  };
};

describe('蔵書検索', () => {
  it('著者名は空白やカンマの違いを無視する', async () => {
    const find = await setup();
    for (const t of ['夏目漱石', '夏目 漱石']) expect(await find('q=' + encodeURIComponent(t))).toBe('a');
    expect(await find('f=author&q=' + encodeURIComponent('川端康成'))).toBe('c');
    expect(await find('f=title&q=' + encodeURIComponent('川端'))).toBe('');
  });
  it('長い出版社名でも検索できる', async () => {
    const find = await setup();
    expect(await find('f=publisher&q=' + encodeURIComponent('とても長い名前の出版社株式会社インターナショナル'))).toBe('d');
  });
  it('出版日で並べ替え(日付なしは最後)', async () => {
    const find = await setup();
    expect(await find('sort=pubdate')).toBe('bacd');
    expect(await find('sort=pubdate_asc')).toBe('cabd');
  });
  it('著者欄を1人ずつに分ける', () => {
    expect(splitAuthors('夏目, 漱石, 1867-1916')).toEqual([{ label: '夏目, 漱石, 1867-1916', term: '夏目, 漱石' }]);
    expect(splitAuthors('A山／作　B川／訳').map((a) => a.term)).toEqual(['A山', 'B川']);
    expect(splitAuthors('X; Y')).toHaveLength(2);
  });
});

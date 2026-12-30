import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fromNdl, fromOpenBD } from '../src/lib/books';
import { buildSearch, parseQuery } from '../src/lib/search';
import { makeDb } from './d1shim';

afterEach(() => vi.unstubAllGlobals());
const reply = (body: string) => vi.stubGlobal('fetch', async () => new Response(body));
const openbd = (series: string, volume: string, part: string) => reply(JSON.stringify([{ summary: { title: '書名', volume, series, pubdate: '202307' },
  onix: { DescriptiveDetail: { Collection: { TitleDetail: { TitleElement: [{ TitleElementLevel: '02', PartNumber: part }] } } } } }]));

describe('書誌の読み取り', () => {
  it('叢書の番号は書名に付けず、シリーズに入れる', async () => {
    openbd('NHK出版新書', '702', '702');
    expect(await fromOpenBD('9784140887028')).toMatchObject({ title: '書名', series: 'NHK出版新書 ; 702', pubDate: '2023-07' });
  });
  it('本の巻数は書名に残す', async () => {
    openbd('ジャンプコミックス', '3', '3');
    expect(await fromOpenBD('9784140887028')).toMatchObject({ title: '書名 3', series: 'ジャンプコミックス' });
  });
  it('国立国会図書館: NDCを読み、分類記号は件名に入れない', async () => {
    reply('<rss><item><dc:title>書名</dc:title><dcterms:issued>2023.7</dcterms:issued><dc:subject>原子力発電--日本</dc:subject><dc:subject xsi:type="dcndl:NDLC">DL213</dc:subject><dc:subject xsi:type="dcndl:NDC10">539.091</dc:subject></item></rss>');
    expect(await fromNdl('9784140887028')).toMatchObject({ ndc: '539.091', subjects: '原子力発電--日本', pubDate: '2023-07' });
  });
  it('登録済みの本の修正(0009)は、叢書の番号だけを移す', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE manifestations(title,series,pub_date,source,updated_at);
      INSERT INTO manifestations VALUES('原発回帰 702','NHK出版新書','202307','openBD + Google Books',''),('新恐竜 ジふ-2-7','小学館ジュニア文庫','2020-02','openBD',''),('日本の歴史. 10','角川まんが学習シリーズ','201506','openBD','');`);
    db.exec(readFileSync('migrations/0009_fix_label_numbers.sql', 'utf8'));
    expect(db.prepare('SELECT title,series,pub_date FROM manifestations').all().map((r: any) => Object.values(r))).toEqual([
      ['原発回帰', 'NHK出版新書 ; 702', '2023-07'], ['新恐竜', '小学館ジュニア文庫 ; ジふ-2-7', '2020-02'], ['日本の歴史. 10', '角川まんが学習シリーズ', '2015-06']]);
  });
});

describe('読み・価格・かな検索', () => {
  it('openBDと国立国会図書館から読みと価格を読む', async () => {
    reply(JSON.stringify([{ summary: { title: '書名' }, onix: { DescriptiveDetail: { Contributor: [{ PersonName: { collationkey: 'ミズノ,ノリユキ' } }] }, ProductSupply: { SupplyDetail: { Price: [{ PriceAmount: '930', CurrencyCode: 'JPY' }] } } } }]));
    expect(await fromOpenBD('9784140887028')).toMatchObject({ authorsKana: 'ミズノ,ノリユキ', price: 930 });
    reply('<rss><item><dc:title>書名</dc:title><dcndl:creatorTranscription>ミズノ, ノリユキ</dcndl:creatorTranscription><dcndl:price>1,200円</dcndl:price></item></rss>');
    expect(await fromNdl('9784140887028')).toMatchObject({ authorsKana: 'ミズノ, ノリユキ', price: 1200 });
  });
  it('ひらがな・カタカナのどちらでも書名と著者を検索できる', async () => {
    const { raw } = makeDb();
    raw.exec(`INSERT INTO manifestations(id,title,title_kana,authors,authors_kana) VALUES('m','原発回帰','ゲンパツ カイキ','水野,倫之','ミズノ, ノリユキ'),('n','どらえもん','','藤子',NULL);
      INSERT INTO items(id,control_number,manifestation_id) VALUES('a',1,'m'),('b',2,'n');`);
    const find = (qs: string) => { const s = buildSearch(parseQuery(new URL('https://x/catalog?' + qs))); return raw.prepare(`SELECT m.id FROM manifestations m WHERE ${s.where}`).all(...s.binds).map((r: any) => r.id); };
    for (const v of ['げんぱつ', 'ゲンパツ']) expect(find('q=' + v)).toEqual(['m']);
    for (const v of ['みずののりゆき', 'ミズノ ノリユキ']) expect(find('f=author&q=' + v)).toEqual(['m']);
    expect(find('title=ドラエモン')).toEqual(['n']);
    expect(find('q=げんぱつ みずの')).toEqual(['m']);
    expect(find('q=' + encodeURIComponent('あ い う え お か き く'))).toEqual([]);
  });
});

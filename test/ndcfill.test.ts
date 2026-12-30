import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeDb } from './d1shim';
import worker from '../src/index';
import { sha256Hex } from '../src/lib/crypto';
import { fromNdl, lookupIsbns } from '../src/lib/books';

vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
afterEach(() => vi.unstubAllGlobals());
const item = (subjects: string) => `<item><title>x</title><dc:title>本</dc:title>${subjects}</item>`;
const rss = (...items: string[]) => new Response(`<rss><channel>${items.join('')}</channel></rss>`);

describe('国立国会図書館の分類番号', () => {
  it('10版を優先し、分類を持つ書誌を選ぶ', async () => {
    let url = '';
    vi.stubGlobal('fetch', async (u: any) => { url = String(u); return rss(item(''), item('<dc:subject xsi:type="dcndl:NDLC">GB71</dc:subject><dc:subject xsi:type="dcndl:NDC9">210.1</dc:subject><dc:subject xsi:type="dcndl:NDC10">210.01</dc:subject>')); });
    expect((await fromNdl('9784041015025'))?.ndc).toBe('210.01');
    expect(url).toContain('dpid=iss-ndl-opac');
  });
  it('まとめて調べるときは1冊ずつ問い合わせ、続けて失敗したら止める', async () => {
    let active = 0, max = 0, count = 0;
    vi.stubGlobal('fetch', async (u: any) => {
      if (!String(u).includes('ndlsearch')) return new Response('[]');
      count++; active++; max = Math.max(max, active); await new Promise((r) => setTimeout(r, 2)); active--;
      return new Response('', { status: 429 });
    });
    const r = await lookupIsbns(['9784041015025', '9784041015032', '9784041015049', '9784041015056']);
    expect([max, count]).toEqual([1, 2]);
    expect(r.get('9784041015056')!.report).toContain('国立国会図書館: 続けて失敗したため中断');
  });
  it('ない本に後から付ける。取れない本は理由を返す', async () => {
    const { db, raw } = makeDb();
    const env: any = { DB: db, APP_NAME: 'テスト図書室', SECRET_KEY: 'test-secret-key-0123456789' };
    raw.exec(`INSERT INTO users(id,display_name,role,status,card_id) VALUES('adm','管理','admin','active','UADM'); INSERT INTO identities(id,user_id,iss,sub,provider) VALUES('i1','adm','iss','a','google');
      INSERT INTO manifestations(id,isbn13,title,ndc,authors_kana,price) VALUES('a','9784041015025','あり',NULL,NULL,NULL),('b','9784041015032','なし',NULL,NULL,NULL),('c','9784041015049','済み','913.6','ナ',500);`);
    raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,'adm','tok','2999-01-01 00:00:00')").run(await sha256Hex('s'));
    vi.stubGlobal('fetch', async (u: any) => (String(u).includes('9784041015025') ? rss(item('<dc:subject xsi:type="dcndl:NDC10">210.1</dc:subject>')) : rss()));
    const res = await worker.fetch(new Request('https://lib.example/admin/api/ndc-fill', { method: 'POST', body: '{}', headers: { cookie: 'sid=s', origin: 'https://lib.example', 'x-csrf-token': 'tok', 'content-type': 'application/json' } }), env, { waitUntil() {}, passThroughOnException() {} } as any);
    expect(await res.json()).toEqual({ ok: true, next: null, results: [{ title: 'あり', added: '分類番号' }, { title: 'なし', reason: '国立国会図書館に該当する書誌がありません', error: false }] });
    expect((raw.prepare("SELECT ndc FROM manifestations WHERE id='a'").get() as any).ndc).toBe('210.1');
  });
});

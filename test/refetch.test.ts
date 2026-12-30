import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeDb } from './d1shim';
import worker from '../src/index';
import { sha256Hex } from '../src/lib/crypto';

vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
afterEach(() => vi.unstubAllGlobals());
const ORIGIN = 'https://lib.example', ISBN = '9784041015025';

async function setup() {
  const { db, raw } = makeDb();
  const env: any = { DB: db, APP_NAME: 'テスト図書室', SECRET_KEY: 'test-secret-key-0123456789' };
  raw.exec(`INSERT INTO users(id,display_name,role,status,card_id) VALUES('adm','管理','admin','active','UADM'),('mem','花子','member','active','UMEM');
    INSERT INTO manifestations(id,isbn13,title,authors,publisher) VALUES('m1','${ISBN}','手で直した書名','','出版社A');
    INSERT INTO items(id,control_number,manifestation_id) VALUES('a',1,'m1');`);
  for (const [sid, uid] of [['s', 'adm'], ['u', 'mem']] as const) raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,?,'tok','2999-01-01 00:00:00')").run(await sha256Hex(sid), uid);
  vi.stubGlobal('caches', { default: { delete: async () => true, match: async () => undefined, put: async () => {} } });
  vi.stubGlobal('fetch', vi.fn(async (u: string) => u.includes('openbd')
    ? new Response(JSON.stringify([{ summary: { title: '取得した書名', author: '取得した著者', publisher: '出版社A', cover: 'https://evil.example/x.jpg' } }]))
    : new Response('', { status: 500 })));
  const call = (path: string, sid = 's', fields?: [string, string][]) => worker.fetch(new Request(ORIGIN + path, { method: fields ? 'POST' : 'GET', body: fields ? new URLSearchParams([['_csrf', 'tok'], ...fields]).toString() : undefined,
    headers: { cookie: 'sid=' + sid, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' } }), env, { waitUntil() {}, passThroughOnException() {} } as any);
  const book = () => raw.prepare("SELECT title,authors,publisher,cover_url FROM manifestations WHERE id='m1'").get() as any;
  return { call, book, env };
}

describe('書誌情報の再取得', () => {
  it('管理者の書籍ページにボタンが出る', async () => {
    const t = await setup();
    expect(await (await t.call('/books/m1')).text()).toContain('書誌情報を再取得');
    expect(await (await t.call('/books/m1', 'u')).text()).not.toContain('書誌情報を再取得');
  });
  it('違う項目を並べて表示し、この時点では変更しない(空欄だけチェック済み)', async () => {
    const t = await setup();
    const html = await (await t.call('/admin/books/m1/refetch', 's', [])).text();
    expect(html).toContain('取得した著者');
    expect(html).toContain('国立国会図書館: HTTP 500');
    expect(html).toMatch(/value="authors" checked/);
    expect(html).not.toMatch(/value="title" checked/);
    expect(html).not.toContain('evil.example');
    expect(html).not.toContain('value="publisher"');
    expect(t.book().title).toBe('手で直した書名');
  });
  it('選んだ項目だけを置き換える。許可していない書影の取得先は入れない', async () => {
    const t = await setup();
    await t.call('/admin/books/m1/refetch/apply', 's', [['use', 'authors'], ['use', 'cover_url'], ['v_authors', '取得した著者'], ['v_title', '取得した書名'], ['v_cover_url', 'https://evil.example/x.jpg'], ['source', 'openBD']]);
    expect(t.book()).toMatchObject({ title: '手で直した書名', authors: '取得した著者', cover_url: null });
  });
  it('利用者は実行できない', async () => {
    const t = await setup();
    expect((await t.call('/admin/books/m1/refetch/apply', 'u', [['use', 'title'], ['v_title', 'x']])).status).toBe(403);
    expect(t.book().title).toBe('手で直した書名');
  });
});

describe('まとめて再取得', () => {
  const run = async (overwrite: boolean) => {
    const t = await setup();
    const res = await worker.fetch(new Request(ORIGIN + '/admin/api/refetch', { method: 'POST', body: JSON.stringify({ codes: ['B000001'], overwrite }), headers: { cookie: 'sid=s', origin: ORIGIN, 'x-csrf-token': 'tok', 'content-type': 'application/json' } }), t.env, { waitUntil() {}, passThroughOnException() {} } as any);
    return { t, j: await res.json() as any };
  };
  it('標準では空欄だけを埋める', async () => {
    const { t, j } = await run(false);
    expect(t.book()).toMatchObject({ title: '手で直した書名', authors: '取得した著者' });
    expect(j.results[0].updated).toContain('著者');
    expect(j.next).toBeNull();
  });
  it('上書きを選ぶと入力済みの項目も置き換える', async () => {
    const { t } = await run(true);
    expect(t.book()).toMatchObject({ title: '取得した書名', cover_url: null });
  });
});

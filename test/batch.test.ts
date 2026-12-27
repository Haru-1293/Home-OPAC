import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeDb } from './d1shim';
import worker from '../src/index';
import { sha256Hex } from '../src/lib/crypto';
import { isbn13CheckDigit } from '../src/lib/isbn';

vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
const ORIGIN = 'https://lib.example';
const isbn = (i: number) => { const h = '97840000' + String(i).padStart(4, '0'); return h + isbn13CheckDigit(h); };

/** 外部の書誌APIの代わり。呼ばれたURLを記録する */
function stubFetch() {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (input: any) => {
    const url = new URL(String(input)); calls.push(url.href);
    if (url.host === 'api.openbd.jp') return new Response(JSON.stringify(url.searchParams.get('isbn')!.split(',').map((i) => (i === isbn(99) ? null : { summary: { isbn: i, title: '本' + i, author: '著者', publisher: '出版社', pubdate: '20200101' } }))));
    return new Response(url.host === 'ndlsearch.ndl.go.jp' ? '<rss></rss>' : '{}');
  });
  return calls;
}
async function setup() {
  const { db, raw } = makeDb();
  const env: any = { DB: db, APP_NAME: 'テスト図書室', SECRET_KEY: 'test-secret-key-0123456789' };
  raw.exec("INSERT INTO users(id,display_name,role,status,card_id) VALUES('adm','管理','admin','active','UADM'); INSERT INTO identities(id,user_id,iss,sub,provider) VALUES('i1','adm','iss','a','google');");
  raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,'adm','tok','2999-01-01 00:00:00')").run(await sha256Hex('s'));
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(ORIGIN + path, { ...init, headers: { cookie: 'sid=s', origin: ORIGIN, 'x-csrf-token': 'tok', ...(init.headers as any) } }), env, { waitUntil() {}, passThroughOnException() {} } as any);
  const batch = (items: object[]) => call('/admin/catalog/register-batch', { method: 'POST', body: JSON.stringify({ items }), headers: { 'content-type': 'application/json' } });
  const all = (sql: string) => raw.prepare(sql).all() as any[];
  return { raw, call, batch, all };
}
afterEach(() => vi.unstubAllGlobals());

describe('まとめて登録', () => {
  it('10冊を1回の呼び出しで登録し、外部通信は21回', async () => {
    const t = await setup(), calls = stubFetch();
    const j = await (await t.batch(Array.from({ length: 10 }, (_, i) => ({ isbn: isbn(i) })))).json() as any;
    expect(j.results.map((r: any) => r.title)).toEqual(Array.from({ length: 10 }, (_, i) => '本' + isbn(i)));
    expect(calls).toHaveLength(21);
    expect(calls.filter((u) => u.includes('openbd'))).toHaveLength(1);
    expect(t.all('SELECT * FROM items')).toHaveLength(10);
  });
  it('登録済みの本は問い合わせない。失敗した冊があっても他は登録する', async () => {
    const t = await setup(), calls = stubFetch();
    await t.batch([{ isbn: isbn(1) }]); calls.length = 0;
    const j = await (await t.batch([{ isbn: isbn(1) }, { isbn: 'abc' }, { isbn: isbn(99) }, { isbn: isbn(2) }])).json() as any;
    expect(j.results.map((r: any) => [r.ok, !!r.owned, !!r.need_title])).toEqual([[false, true, false], [false, false, false], [false, false, true], [true, false, false]]);
    expect(calls).toHaveLength(5); // openBD 1回 + 新しい2冊 × 2
  });
  it('11冊以上は受け付けない', async () => {
    const t = await setup(), calls = stubFetch();
    expect((await t.batch(Array.from({ length: 11 }, (_, i) => ({ isbn: isbn(i) })))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe('CSV取り込み', () => {
  it('1回の呼び出しで10行ずつ、外部通信は21回まで', async () => {
    const t = await setup(), calls = stubFetch();
    const form = new FormData(); form.set('_csrf', 'tok');
    form.set('file', new File(['管理番号,ISBN\n' + Array.from({ length: 23 }, (_, i) => `B${String(i + 1).padStart(6, '0')},${isbn(i)}`).join('\n')], 'a.csv', { type: 'text/csv' }));
    const id = (await t.call('/admin/import', { method: 'POST', body: form })).headers.get('location')!.split('/').pop()!;
    const step = async () => (await (await t.call(`/admin/api/import/${id}/step`, { method: 'POST' })).json()) as any;
    expect(await step()).toMatchObject({ done: 10, pending: 13 });
    expect(calls).toHaveLength(21);
    await step();
    expect(await step()).toMatchObject({ done: 23, pending: 0, held: 0, failed: 0 });
    expect(t.all('SELECT * FROM items')).toHaveLength(23);
  });
  it('途中で切れた行は、やり直すと完了になる', async () => {
    const t = await setup(); stubFetch();
    t.raw.exec(`INSERT INTO import_jobs(id,created_by,total) VALUES('j','adm',1);
      INSERT INTO manifestations(id,isbn13,title) VALUES('m','${isbn(1)}','本');
      INSERT INTO items(id,control_number,manifestation_id) VALUES('it',5,'m');
      INSERT INTO import_rows(job_id,line_no,control_number,isbn,state) VALUES('j',2,5,'${isbn(1)}','pending');`);
    expect(await (await t.call('/admin/api/import/j/step', { method: 'POST' })).json()).toMatchObject({ done: 1, held: 0, pending: 0 });
  });
});

describe('CSVの行数', () => {
  it('1000行を超えるファイルは受け付けない', async () => {
    const t = await setup(); const form = new FormData(); form.set('_csrf', 'tok');
    form.set('file', new File(['管理番号,ISBN\n' + Array.from({ length: 1001 }, (_, i) => `B${String(i + 1).padStart(6, '0')},${isbn(i)}`).join('\n')], 'a.csv'));
    await t.call('/admin/import', { method: 'POST', body: form });
    expect(t.all('SELECT * FROM import_jobs')).toHaveLength(0);
  });
});

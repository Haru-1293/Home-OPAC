import { describe, it, expect, vi } from 'vitest';
import { makeDb } from './d1shim';
import worker from '../src/index';
import { sha256Hex } from '../src/lib/crypto';

vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
const ORIGIN = 'https://lib.example';

async function setup() {
  const { db, raw } = makeDb();
  const env: any = { DB: db, APP_NAME: 'テスト図書室', SECRET_KEY: 'test-secret-key-0123456789' };
  raw.exec(`INSERT INTO users(id,display_name,role,status,card_id) VALUES('adm','管理','admin','active','UADM'),('mem','花子','member','active','UMEM');
    INSERT INTO identities(id,user_id,iss,sub,provider) VALUES('i1','adm','iss','a','google'),('i2','mem','iss','m','google');
    INSERT INTO shelves(id,kind,number,tiers) VALUES('s1','文庫','01',3);
    INSERT INTO manifestations(id,title) VALUES('m1','本の一'),('m2','本の二');
    INSERT INTO items(id,control_number,manifestation_id,status) VALUES('a',1,'m1','available'),('b',2,'m1','on_loan'),('c',3,'m2','available'),('d',4,'m2','withdrawn');`);
  for (const [sid, uid] of [['s', 'adm'], ['u', 'mem']] as const) raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,?,'tok','2999-01-01 00:00:00')").run(await sha256Hex(sid), uid);
  const call = (path: string, sid = 's', init: RequestInit = {}) => worker.fetch(new Request(ORIGIN + path, { ...init, headers: { cookie: 'sid=' + sid, origin: ORIGIN, ...(init.headers as any) } }), env, { waitUntil() {}, passThroughOnException() {} } as any);
  const move = (fields: [string, string][], sid = 's') => call('/admin/catalog-relocate', sid, { method: 'POST', body: new URLSearchParams([['_csrf', 'tok'], ...fields]).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const places = () => (raw.prepare('SELECT control_number n,shelf_id s,tier t FROM items ORDER BY n').all() as any[]).map((x) => `${x.n}:${x.s ?? '-'}:${x.t ?? '-'}`);
  return { call, move, places };
}

describe('検索結果からの一括場所変更', () => {
  it('管理者だけに冊子のチェックボックスが出る(除籍は出ない)', async () => {
    const t = await setup();
    const html = await (await t.call('/catalog')).text();
    expect([...html.matchAll(/name="c" value="(\d+)"/g)].map((m) => m[1]).sort()).toEqual(['1', '2', '3']);
    expect(await (await t.call('/catalog', 'u')).text()).not.toContain('name="c"');
    expect(await (await t.call('/catalog', 'none')).text()).not.toContain('name="c"');
  });
  it('選んだ冊子だけを移し、元の検索条件に戻る', async () => {
    const t = await setup();
    const r = await t.move([['c', '1'], ['c', '3'], ['location', 's1:2'], ['back', '/catalog?q=%E6%9C%AC&page=1']]);
    expect(r.headers.get('location')).toBe('/catalog?q=%E6%9C%AC&page=1');
    expect(t.places()).toEqual(['1:s1:2', '2:-:-', '3:s1:2', '4:-:-']);
    await t.move([['c', '1'], ['location', 'none']]);
    expect(t.places()[0]).toBe('1:-:-');
  });
  it('外部への戻り先や権限のない利用者は受け付けない', async () => {
    const t = await setup();
    const r = await t.move([['c', '1'], ['location', 's1:1'], ['back', 'https://evil.example/']]);
    expect(r.headers.get('location')).toBe('/catalog');
    await t.move([['c', '3'], ['location', 's1:1']], 'u');
    expect(t.places()[2]).toBe('3:-:-');
  });
});

describe('書籍一覧', () => {
  const titles = (html: string) => [...html.matchAll(/href="\/books\/m\d">([^<]+)</g)].map((m) => m[1]);
  it('冊子を選んで移せて、同じ画面に戻る', async () => {
    const t = await setup();
    const html = await (await t.call('/admin/catalog')).text();
    expect([...html.matchAll(/name="c" value="(\d+)"/g)]).toHaveLength(3);
    const r = await t.move([['c', '2'], ['location', 's1:3'], ['back', '/admin/catalog?q=&sort=title&page=1']]);
    expect(r.headers.get('location')).toBe('/admin/catalog?q=&sort=title&page=1');
    expect(t.places()[1]).toBe('2:s1:3');
  });
  it('並び順を変えられる', async () => {
    const t = await setup();
    expect(titles(await (await t.call('/admin/catalog?sort=title')).text())).toEqual(['本の一', '本の二']);
    expect(titles(await (await t.call('/admin/catalog?sort=control')).text())).toEqual(['本の一', '本の二']);
    expect((await t.call('/admin/catalog?sort=%27bad')).status).toBe(200);
  });
});

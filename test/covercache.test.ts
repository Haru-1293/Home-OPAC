import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeDb } from './d1shim';
import worker from '../src/index';
import { sha256Hex } from '../src/lib/crypto';
import { coverSeconds } from '../src/lib/coverCache';

vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
const ORIGIN = 'https://lib.example';

async function setup() {
  const { db, raw } = makeDb();
  const env: any = { DB: db, APP_NAME: 'テスト図書室', SECRET_KEY: 'test-secret-key-0123456789' };
  raw.exec(`INSERT INTO users(id,display_name,role,status,card_id) VALUES('adm','管理','admin','active','UADM');
    INSERT INTO identities(id,user_id,iss,sub,provider) VALUES('i1','adm','iss','a','google');
    INSERT INTO manifestations(id,isbn13,title) VALUES('m1','9784003101018','本');`);
  raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,'adm','tok','2999-01-01 00:00:00')").run(await sha256Hex('s'));
  const store = new Map<string, Response>();
  vi.stubGlobal('caches', { default: { match: async (r: Request) => store.get(r.url)?.clone(), put: async (r: Request, res: Response) => { store.set(r.url, res); }, delete: async (r: Request) => store.delete(r.url) } });
  const fetched: string[] = [];
  vi.stubGlobal('fetch', async (u: any) => { fetched.push(String(u)); return new Response(new Uint8Array(500), { headers: { 'content-type': 'image/jpeg' } }); });
  const waits: Promise<unknown>[] = [];
  const call = async (path: string, sid = 's', init: RequestInit = {}) => {
    const r = await worker.fetch(new Request(ORIGIN + path, { ...init, headers: { cookie: 'sid=' + sid, origin: ORIGIN, ...(init.headers as any) } }), env, { waitUntil: (p: Promise<unknown>) => { waits.push(p); }, passThroughOnException() {} } as any);
    await Promise.all(waits); return r;
  };
  const save = (value: string, unit: string) => call('/admin/settings/cover-cache', 's', { method: 'POST', body: new URLSearchParams({ _csrf: 'tok', value, unit }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cc = async (sid = 's') => (await call('/cover/m1', sid)).headers.get('cache-control');
  return { call, save, cc, fetched };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('書影のキャッシュ期間', () => {
  it('分・時間・日を秒にする(1分〜365日)', () => {
    expect([coverSeconds('30', 'm'), coverSeconds('2', 'h'), coverSeconds('7', 'd')]).toEqual([1800, 7200, 604800]);
    for (const [v, u] of [['0', 'd'], ['366', 'd'], ['-1', 'h'], ['1.5', 'h'], ['1', 'x']]) expect(coverSeconds(v!, u!)).toBeNull();
  });
  it('初期値は1日。ログイン中はprivate', async () => {
    const t = await setup();
    expect(await t.cc()).toBe('private, max-age=86400');
    expect(await t.cc('none')).toMatch(/^public, max-age=86\d{3}$/);
    expect(t.fetched).toHaveLength(1);
  });
  it('設定した期間を使い、期間を過ぎたら取り直す', async () => {
    const t = await setup();
    await t.save('10', 'm');
    expect(await t.cc()).toBe('private, max-age=600');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    expect(await t.cc()).toBe('private, max-age=600');
    expect(t.fetched).toHaveLength(2);
    const html = await (await t.call('/admin/settings')).text();
    expect(html).toContain('value="10"');
  });
});

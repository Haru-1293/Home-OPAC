import { describe, it, expect, vi } from 'vitest';
import { makeDb } from './d1shim';
import worker from '../src/index';
import { sha256Hex } from '../src/lib/crypto';
import { exportBackup, restoreBackup } from '../src/lib/backup';

vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
const ORIGIN = 'https://lib.example';
const ISBN = '9784041015025';

async function setup() {
  const { db, raw } = makeDb();
  const env: any = { DB: db, APP_NAME: 'テスト図書室', SECRET_KEY: 'test-secret-key-0123456789' };
  raw.exec(`INSERT INTO users(id,display_name,role,status,card_id) VALUES('adm','管理','admin','active','UADM'),('mem','花子','member','active','UMEM'),('oth','太郎','member','active','UOTH');
    INSERT INTO identities(id,user_id,iss,sub,provider) VALUES('i1','adm','iss','a','google'),('i2','mem','iss','m','google');
    INSERT INTO manifestations(id,isbn13,title,authors) VALUES('m1','${ISBN}','本の一','著者');`);
  for (const [sid, uid] of [['s', 'adm'], ['u', 'mem'], ['o', 'oth']] as const) raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,?,'tok','2999-01-01 00:00:00')").run(await sha256Hex(sid), uid);
  const call = (path: string, sid = 'u', fields?: Record<string, string>) => worker.fetch(new Request(ORIGIN + path, {
    method: fields ? 'POST' : 'GET', body: fields ? new URLSearchParams({ _csrf: 'tok', ...fields }).toString() : undefined,
    headers: { cookie: 'sid=' + sid, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' } }), env, { waitUntil() {}, passThroughOnException() {} } as any);
  const list = () => raw.prepare('SELECT id,user_id u,isbn13,title,status,reply FROM purchase_requests ORDER BY rowid').all() as any[];
  return { db, raw, call, list };
}

describe('購入リクエスト', () => {
  it('利用者が出し、本人の画面と管理画面に出る', async () => {
    const t = await setup();
    await t.call('/my-library/requests', 'u', { isbn: ISBN, memo: '読みたい' });
    await t.call('/my-library/requests', 'u', { title: '番号のない本' });
    expect(t.list().map((r) => [r.u, r.title, r.status])).toEqual([['mem', '本の一', 'pending'], ['mem', '番号のない本', 'pending']]);
    expect(await (await t.call('/my-library')).text()).toContain('番号のない本');
    expect(await (await t.call('/my-library', 'o')).text()).not.toContain('番号のない本');
    expect(await (await t.call('/admin/requests', 's')).text()).toContain('花子');
    expect(await (await t.call('/admin', 's')).text()).toContain('未対応の購入リクエストが2件');
  });
  it('同じ本の重複、蔵書にある本、不正なISBNは受け付けない', async () => {
    const t = await setup();
    await t.call('/my-library/requests', 'u', { isbn: ISBN });
    await t.call('/my-library/requests', 'u', { isbn: ISBN });
    await t.call('/my-library/requests', 'u', { isbn: '123' });
    await t.call('/my-library/requests', 'u', {});
    expect(t.list()).toHaveLength(1);
    t.raw.exec("DELETE FROM purchase_requests; INSERT INTO items(id,control_number,manifestation_id) VALUES('a',1,'m1')");
    await t.call('/my-library/requests', 'u', { isbn: ISBN });
    expect(t.list()).toHaveLength(0);
  });
  it('気になった本からリクエストできる(他人の行は使えない)', async () => {
    const t = await setup();
    t.raw.exec("INSERT INTO wishlist(id,user_id,manifestation_id,memo) VALUES('w1','mem','m1','ぜひ')");
    await t.call('/my-library/wishlist/w1/request', 'o', {});
    expect(t.list()).toHaveLength(0);
    await t.call('/my-library/wishlist/w1/request', 'u', {});
    expect(t.list()[0]).toMatchObject({ u: 'mem', isbn13: ISBN, title: '本の一' });
  });
  it('管理者が蔵書に登録すると「入荷」になる', async () => {
    const t = await setup();
    await t.call('/my-library/requests', 'u', { isbn: ISBN });
    await t.call('/admin/books/m1/items', 's', {});
    expect(t.list()[0].status).toBe('arrived');
    expect(await (await t.call('/admin/requests?s=arrived', 's')).text()).toContain('本の一');
  });
  it('管理者は状態と返事を変えられ、利用者は他人の分を操作できない', async () => {
    const t = await setup();
    await t.call('/my-library/requests', 'u', { title: '欲しい本' });
    const id = t.list()[0].id;
    await t.call(`/admin/requests/${id}`, 'u', { status: 'declined' });
    await t.call(`/my-library/requests/${id}/delete`, 'o', {});
    expect(t.list()[0].status).toBe('pending');
    await t.call(`/admin/requests/${id}`, 's', { status: 'planned', reply: '来月買います' });
    expect(t.list()[0]).toMatchObject({ status: 'planned', reply: '来月買います' });
    expect(await (await t.call('/my-library')).text()).toContain('来月買います');
    await t.call(`/my-library/requests/${id}/delete`, 'u', {});
    expect(t.list()).toHaveLength(0);
  });
  it('バックアップに含まれ、古いバックアップも復元できる', async () => {
    const t = await setup();
    await t.call('/my-library/requests', 'u', { title: '欲しい本' });
    const b = await exportBackup(t.db);
    expect(b.tables.purchase_requests).toHaveLength(1);
    const me = { id: 'adm', sessionHash: await sha256Hex('s') };
    await restoreBackup(t.db, JSON.stringify(b), me);
    expect(t.list()).toHaveLength(1);
    delete (b.tables as any).purchase_requests;
    await restoreBackup(t.db, JSON.stringify(b), me);
    expect(t.list()).toHaveLength(0);
  });
});

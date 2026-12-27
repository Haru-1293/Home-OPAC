import { describe, it, expect, vi } from 'vitest';
import { makeDb } from './d1shim';
import worker from '../src/index';
import { sha256Hex } from '../src/lib/crypto';
import { exportBackup, restoreBackup } from '../src/lib/backup';
import { removeCopy, removeBook } from '../src/lib/removal';

vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
const ORIGIN = 'https://lib.example';

async function setup() {
  const { db, raw } = makeDb();
  const env: any = { DB: db, APP_NAME: 'テスト図書室', SECRET_KEY: 'test-secret-key-0123456789' };
  raw.exec(`INSERT INTO users(id,display_name,role,status,card_id) VALUES('adm','管理','admin','active','UADM'),('mem','花子','member','active','UMEM');
    INSERT INTO identities(id,user_id,iss,sub,provider) VALUES('i1','adm','iss','a','google');
    INSERT INTO shelves(id,kind,number,tiers) VALUES('s1','文庫','01',3);`);
  raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,'adm','tok','2999-01-01 00:00:00')").run(await sha256Hex('s'));
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(ORIGIN + path, { ...init, headers: { cookie: 'sid=s', origin: ORIGIN, ...(init.headers as any) } }), env, { waitUntil() {}, passThroughOnException() {} } as any);
  const post = (path: string, fields: Record<string, string>) => call(path, { method: 'POST', body: new URLSearchParams({ _csrf: 'tok', ...fields }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const all = (sql: string) => raw.prepare(sql).all() as any[];
  const notice = (r: Response) => { const m = /flash=([^;]+)/.exec(r.headers.get('set-cookie') || ''); return m ? JSON.parse(decodeURIComponent(m[1]!)) : {}; };
  return { db, raw, env, call, post, all, notice };
}
const book = (raw: any, id: string, isbn: string | null, title: string) => raw.prepare('INSERT INTO manifestations(id,isbn13,title) VALUES(?,?,?)').run(id, isbn, title);
const copy = (raw: any, n: number, mid: string, status = 'available') => raw.prepare("INSERT INTO items(id,control_number,manifestation_id,shelf_id,tier,status) VALUES(?,?,?,'s1',1,?)").run('it' + n, n, mid, status);
const loan = (raw: any, id: string, item: string, returned: string | null, due = '2000-01-01') => raw.prepare("INSERT INTO loans(id,item_id,user_id,due_date,returned_at) VALUES(?,?,'mem',?,?)").run(id, item, due, returned);

describe('ISBNがない本', () => {
  it('書名だけで複数冊を登録し、後から冊子を追加できる', async () => {
    const t = await setup();
    const r = await t.post('/admin/catalog/register-manual', { title: '同人誌', count: '2', shelf_id: 's1', tier: '2' });
    const mid = t.all('SELECT id,isbn13,title FROM manifestations')[0]!;
    expect([mid.isbn13, mid.title]).toEqual([null, '同人誌']);
    expect(r.headers.get('location')).toBe('/admin/books/' + mid.id);
    await t.post(`/admin/books/${mid.id}/items`, { control: 'B000050' });
    expect(t.all('SELECT control_number n FROM items ORDER BY n').map((x) => x.n)).toEqual([1, 2, 50]);
    expect(await (await t.call(`/admin/books/${mid.id}`)).text()).toContain('ISBNなし');
    expect((await t.call(`/books/${mid.id}`)).status).toBe(200);
  });
  it('指定が不正なら書誌を作らない', async () => {
    const t = await setup();
    for (const f of [{ title: '' } as Record<string, string>, { title: 'a', shelf_id: 's1', tier: '9' }, { title: 'a', count: '2', control: 'B000001' }, { title: 'a', count: '99' }]) await t.post('/admin/catalog/register-manual', f);
    expect(t.all('SELECT * FROM manifestations')).toHaveLength(0);
  });
});

describe('持っている本の警告', () => {
  it('2冊目は確認してから登録する', async () => {
    const t = await setup(); book(t.raw, 'm1', '9784003101018', '坊っちゃん'); copy(t.raw, 1, 'm1'); t.raw.exec("UPDATE settings SET value='2' WHERE key='next_control_number'");
    const json = async (item: object) => ((await (await t.call('/admin/catalog/register-batch', { method: 'POST', body: JSON.stringify({ items: [item] }), headers: { 'content-type': 'application/json', 'x-csrf-token': 'tok' } })).json()) as any).results[0];
    expect(await json({ isbn: '9784003101018' })).toMatchObject({ ok: false, owned: 1 });
    const page = await (await t.post('/admin/catalog/register', { isbn: '9784003101018' })).text();
    expect(page).toContain('もう1冊登録する');
    expect(t.all('SELECT * FROM items')).toHaveLength(1);
    expect(await json({ isbn: '9784003101018', again: true })).toMatchObject({ ok: true });
    await t.post('/admin/catalog/register', { isbn: '9784003101018', again: '1' });
    expect(t.all('SELECT * FROM items')).toHaveLength(3);
  });
});

describe('登録ミスの取り消し', () => {
  it('冊子は未登録のしおりに戻り、最後の1冊なら書誌も消える', async () => {
    const t = await setup(); book(t.raw, 'm1', null, 'a'); copy(t.raw, 1, 'm1'); copy(t.raw, 2, 'm1'); loan(t.raw, 'l1', 'it1', '2026-01-01');
    expect(await removeCopy(t.db, 1)).toMatchObject({ ok: true, bookDeleted: false });
    expect(t.all("SELECT manifestation_id m,shelf_id s FROM items WHERE id='it1'")[0]).toMatchObject({ m: null, s: null });
    expect(t.all('SELECT * FROM loans')).toHaveLength(0);
    expect(await removeCopy(t.db, 2)).toMatchObject({ ok: true, bookDeleted: true });
    expect(t.all('SELECT * FROM manifestations')).toHaveLength(0);
  });
  it('貸出中は取り消せない。本の削除は予約と気になった本も消す', async () => {
    const t = await setup(); book(t.raw, 'm1', null, 'a'); copy(t.raw, 1, 'm1', 'on_loan'); loan(t.raw, 'l1', 'it1', null);
    expect(await removeCopy(t.db, 1)).toMatchObject({ ok: false });
    expect(await removeBook(t.db, 'm1')).toMatchObject({ ok: false });
    t.raw.exec("UPDATE loans SET returned_at='2026-01-01'; UPDATE items SET status='available'; INSERT INTO reservations(id,manifestation_id,user_id) VALUES('r','m1','mem'); INSERT INTO wishlist(id,user_id,manifestation_id) VALUES('w','mem','m1')");
    const r = await t.post('/admin/books/m1/delete', {});
    expect(r.headers.get('location')).toBe('/admin/catalog');
    for (const table of ['manifestations', 'loans', 'reservations', 'wishlist']) expect(t.all(`SELECT * FROM ${table}`)).toHaveLength(0);
    expect(t.all('SELECT * FROM items')).toHaveLength(1);
  });
});

describe('バックアップと復元', () => {
  const me = async () => ({ id: 'adm', sessionHash: await sha256Hex('s') });
  it('保存した内容に戻り、今のログインと採番は保たれる', async () => {
    const t = await setup(); book(t.raw, 'm1', '9784003101018', '"引用" と \'引用\'\n改行'); copy(t.raw, 1, 'm1'); loan(t.raw, 'l1', 'it1', null);
    const res = await t.call('/admin/backup/download');
    expect(res.headers.get('content-disposition')).toContain('.json');
    const file = await res.text(), saved = JSON.parse(file);
    expect(Object.keys(saved.tables)).not.toContain('sessions');
    t.raw.exec("DELETE FROM loans; DELETE FROM items; DELETE FROM manifestations; UPDATE settings SET value='41' WHERE key='next_control_number'");
    book(t.raw, 'm2', null, '後から');
    const form = new FormData(); form.set('_csrf', 'tok'); form.set('word', '復元'); form.set('file', new File([file], 'b.json'));
    const r = await t.call('/admin/backup/restore', { method: 'POST', body: form });
    expect(t.notice(r).ok).toContain('復元しました');
    expect(t.all('SELECT title FROM manifestations').map((x) => x.title)).toEqual(['"引用" と \'引用\'\n改行']);
    expect(t.all('SELECT * FROM loans')).toHaveLength(1);
    expect(t.all("SELECT value FROM settings WHERE key='next_control_number'")[0].value).toBe('41');
    expect((await t.call('/admin/backup')).status).toBe(200);
  });
  it('管理者が含まれない・壊れたファイルは何も変えない', async () => {
    const t = await setup(); book(t.raw, 'm1', null, '残る');
    const good = await exportBackup(t.db);
    const noAdmin = { ...good, tables: { ...good.tables, users: good.tables.users!.filter((u) => u.id !== 'adm') } };
    const noLogin = { ...good, tables: { ...good.tables, identities: [] } };
    const broken = { ...good, tables: { ...good.tables, items: [{ id: 'x', control_number: 1, manifestation_id: 'none' }] } };
    for (const bad of ['xx', '{}', JSON.stringify(noAdmin), JSON.stringify(noLogin), JSON.stringify(broken)])
      await expect(restoreBackup(t.db, bad, await me())).rejects.toThrow();
    expect(t.all('SELECT title FROM manifestations')).toHaveLength(1);
    expect(t.all('SELECT * FROM users')).toHaveLength(2);
  });
  it('一般利用者は使えない', async () => {
    const t = await setup(); t.raw.exec("UPDATE users SET role='member' WHERE id='adm'");
    for (const p of ['/admin/backup', '/admin/backup/download', '/admin/loans']) expect((await t.call(p)).status).toBe(403);
    expect((await t.post('/admin/books/m1/delete', {})).status).toBe(403);
  });
});

describe('貸出中の一覧', () => {
  it('超過を示し、返却にできる', async () => {
    const t = await setup(); book(t.raw, 'm1', null, '吾輩は猫である'); copy(t.raw, 1, 'm1', 'on_loan'); loan(t.raw, 'l1', 'it1', null);
    const page = await (await t.call('/admin/loans?f=overdue')).text();
    for (const s of ['花子', '吾輩は猫である', '日超過']) expect(page).toContain(s);
    await t.post('/admin/loans/1/return', {});
    expect(t.all('SELECT status FROM items')[0].status).toBe('available');
  });
});

describe('ホーム画面への追加', () => {
  it('マニフェストにアプリ名とアイコンがある', async () => {
    const t = await setup(), m = await (await t.call('/manifest.webmanifest')).json() as any;
    expect([m.name, m.display, m.icons.length]).toEqual(['テスト図書室', 'standalone', 3]);
  });
});

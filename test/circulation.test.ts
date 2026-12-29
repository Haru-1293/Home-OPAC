import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeDb } from './d1shim';
import { loanItem, returnItem, renewItem, reserve, cancelReservation, findItemByControl } from '../src/lib/circulation';
import { registerItem } from '../src/routes/admin';
import { upsertManifestation, allocateControlNumbers } from '../src/lib/catalog';
import { buildSearch, parseQuery } from '../src/lib/search';
import type { SessionUser } from '../src/env';
vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));

let db: D1Database, raw: any;
const admin: SessionUser = { id: 'a1', displayName: 'admin', email: null, role: 'admin', cardId: 'UAAAAAAAAAAA' };
async function user(id: string) { await db.prepare('INSERT INTO users(id,display_name,card_id) VALUES(?,?,?)').bind(id, id, 'U' + id.padEnd(11, 'X')).run(); }
async function book(isbn = '9784003101018', title = '吾輩は猫である') { return upsertManifestation(db, { isbn13: isbn, title, authors: '夏目漱石', publisher: '岩波書店', source: 't' }); }
beforeEach(async () => { ({ db, raw } = makeDb()); await user('a1'); await user('u1'); await user('u2'); await user('u3'); });

describe('所蔵登録・管理番号', () => {
  it('自動採番は連番で再利用しない', async () => {
    const m = await book();
    const a = await registerItem(db, m, null, null, null), b = await registerItem(db, m, null, null, null);
    expect(a).toEqual({ ok: true, control: 1 }); expect(b).toEqual({ ok: true, control: 2 });
  });
  it('同一ISBNで複数冊(別管理番号)', async () => {
    const m = await book(); await registerItem(db, m, 10, null, null); await registerItem(db, m, 11, null, null);
    const r = await db.prepare('SELECT COUNT(*) n FROM items WHERE manifestation_id=?').bind(m).first<{ n: number }>(); expect(r!.n).toBe(2);
  });
  it('登録済み番号の再利用は拒否、先行発行(未登録)しおりには紐付け', async () => {
    const m = await book(); await registerItem(db, m, 5, null, null);
    expect((await registerItem(db, m, 5, null, null)).ok).toBe(false);
    const [n] = await allocateControlNumbers(db, 1); await db.prepare('INSERT INTO items(id,control_number) VALUES(?,?)').bind('x', n).run();
    expect((await registerItem(db, m, n, null, null)).ok).toBe(true);
    expect((await findItemByControl(db, n))!.manifestation_id).toBe(m);
  });
  it('手動番号は採番カウンタを追い越して進める', async () => {
    const m = await book(); await registerItem(db, m, 50, null, null);
    expect((await registerItem(db, m, null, null, null))).toEqual({ ok: true, control: 51 });
  });
});

describe('棚・段', () => {
  it('段は1〜段数のみ、棚未指定は段なし', async () => {
    const m = await book(); await db.prepare('INSERT INTO shelves(id,kind,number,tiers) VALUES(?,?,?,?)').bind('s1', '文庫', '01', 5).run();
    expect((await registerItem(db, m, null, 's1', 6)).ok).toBe(false);
    expect((await registerItem(db, m, null, 's1', 0)).ok).toBe(false);
    const ok = await registerItem(db, m, null, 's1', 5); expect(ok.ok).toBe(true);
    const it = await findItemByControl(db, (ok as any).control); expect(it!.shelf_name).toBe('文庫01'); expect(it!.tier).toBe(5);
  });
  it('棚種+棚番の重複は一意制約で拒否、先頭ゼロ保持', async () => {
    await db.prepare('INSERT INTO shelves(id,kind,number,tiers) VALUES(?,?,?,?)').bind('s1', '文庫', '01', 5).run();
    await expect(db.prepare('INSERT INTO shelves(id,kind,number,tiers) VALUES(?,?,?,?)').bind('s2', '文庫', '01', 3).run()).rejects.toThrow();
    await db.prepare('INSERT INTO shelves(id,kind,number,tiers) VALUES(?,?,?,?)').bind('s3', '新書', '01', 3).run();
    expect((await db.prepare('SELECT number FROM shelves WHERE id=?').bind('s1').first<{ number: string }>())!.number).toBe('01');
  });
});

describe('貸出・返却', () => {
  it('貸出→二重貸出拒否→返却', async () => {
    const m = await book(); await registerItem(db, m, 1, null, null);
    const r = await loanItem(db, 1, 'u1', admin); expect(r.ok).toBe(true);
    expect((await findItemByControl(db, 1))!.status).toBe('on_loan');
    const dup = await loanItem(db, 1, 'u2', admin); expect(dup.ok).toBe(false);
    expect((await returnItem(db, 1, admin)).ok).toBe(true);
    expect((await findItemByControl(db, 1))!.status).toBe('available');
    expect((await returnItem(db, 1, admin)).ok).toBe(false);
  });
  it('DB一意制約: 未返却ローンは1冊1件(アプリ層を迂回しても二重不可)', async () => {
    const m = await book(); await registerItem(db, m, 1, null, null); await loanItem(db, 1, 'u1', admin);
    const it = await findItemByControl(db, 1);
    await expect(db.prepare("INSERT INTO loans(id,item_id,user_id,due_date) VALUES('z',?,?,'2030-01-01')").bind(it!.id, 'u2').run()).rejects.toThrow();
  });
  it('書誌未登録・除籍・存在しない番号は貸出不可', async () => {
    await db.prepare('INSERT INTO items(id,control_number) VALUES(?,?)').bind('i9', 9).run();
    expect((await loanItem(db, 9, 'u1', admin)).ok).toBe(false);
    expect((await loanItem(db, 999, 'u1', admin)).ok).toBe(false);
    const m = await book(); await registerItem(db, m, 2, null, null); await db.prepare("UPDATE items SET status='withdrawn' WHERE control_number=2").run();
    expect((await loanItem(db, 2, 'u1', admin)).ok).toBe(false);
  });
  it('貸出上限', async () => {
    await db.prepare("UPDATE settings SET value='1' WHERE key='max_loans'").run();
    const m = await book(); await registerItem(db, m, 1, null, null); await registerItem(db, m, 2, null, null);
    expect((await loanItem(db, 1, 'u1', admin)).ok).toBe(true); expect((await loanItem(db, 2, 'u1', admin)).ok).toBe(false);
  });
  it('停止中の利用者には貸出不可', async () => {
    await db.prepare("UPDATE users SET status='suspended' WHERE id='u1'").run();
    const m = await book(); await registerItem(db, m, 1, null, null); expect((await loanItem(db, 1, 'u1', admin)).ok).toBe(false);
  });
  it('管理者も通常利用者として借りられる(同一モデル)', async () => {
    const m = await book(); await registerItem(db, m, 1, null, null); expect((await loanItem(db, 1, 'a1', admin)).ok).toBe(true);
  });
});

describe('予約・延長', () => {
  it('貸出中なら予約でき、返却で受取可能に繰り上がり、他人は借りられない', async () => {
    const m = await book(); await registerItem(db, m, 1, null, null);
    expect((await reserve(db, m, 'u2')).ok).toBe(false); // 貸出可能なうちは予約不可
    await loanItem(db, 1, 'u1', admin);
    expect((await reserve(db, m, 'u2')).ok).toBe(true); expect((await reserve(db, m, 'u2')).ok).toBe(false);
    const ret = await returnItem(db, 1, admin); expect(ret.ok && ret.readyFor).toEqual(['u2']);
    expect((await loanItem(db, 1, 'u3', admin)).ok).toBe(false);
    expect((await loanItem(db, 1, 'u2', admin)).ok).toBe(true);
    expect((await db.prepare("SELECT status FROM reservations WHERE user_id='u2'").first<{ status: string }>())!.status).toBe('fulfilled');
  });
  it('待ち順(先着)', async () => {
    const m = await book(); await registerItem(db, m, 1, null, null); await loanItem(db, 1, 'a1', admin);
    await reserve(db, m, 'u1'); await new Promise((r) => setTimeout(r, 1100)); await reserve(db, m, 'u2');
    const ret = await returnItem(db, 1, admin); expect(ret.ok && ret.readyFor).toEqual(['u1']);
  }, 10000);
  it('受取可能の予約取消で次の人へ繰り上げ', async () => {
    const m = await book(); await registerItem(db, m, 1, null, null); await loanItem(db, 1, 'a1', admin);
    await reserve(db, m, 'u1'); await reserve(db, m, 'u2'); await returnItem(db, 1, admin);
    const r1 = await db.prepare("SELECT id FROM reservations WHERE user_id='u1'").first<{ id: string }>();
    expect((await cancelReservation(db, r1!.id, 'u2', false)).ok).toBe(false); // 他人は取消不可
    expect((await cancelReservation(db, r1!.id, 'u1', false)).ok).toBe(true);
    expect((await db.prepare("SELECT status FROM reservations WHERE user_id='u2'").first<{ status: string }>())!.status).toBe('ready');
  });
  it('延長: 上限・予約あり・他人の貸出', async () => {
    await db.prepare("UPDATE settings SET value='1' WHERE key='max_renewals'").run();
    const m = await book(); await registerItem(db, m, 1, null, null); await loanItem(db, 1, 'u1', admin);
    expect((await renewItem(db, 1, admin, 'u2')).ok).toBe(false);
    expect((await renewItem(db, 1, admin, 'u1')).ok).toBe(true);
    expect((await renewItem(db, 1, admin, 'u1')).ok).toBe(false);
  });
  it('予約が入っていると延長不可', async () => {
    const m = await book(); await registerItem(db, m, 1, null, null); await loanItem(db, 1, 'u1', admin); await reserve(db, m, 'u2');
    expect((await renewItem(db, 1, admin)).ok).toBe(false);
  });
  it('複数冊: 空きがあれば予約者以外も借りられる', async () => {
    const m = await book(); await registerItem(db, m, 1, null, null); await registerItem(db, m, 2, null, null);
    await loanItem(db, 1, 'a1', admin); await loanItem(db, 2, 'a1', admin);
    await reserve(db, m, 'u1'); await returnItem(db, 1, admin); // u1がready、空き1冊
    await returnItem(db, 2, admin); // 空き2冊, ready=1
    expect((await loanItem(db, 2, 'u3', admin)).ok).toBe(true); // 2冊中1冊はu1用に残る
    expect((await loanItem(db, 1, 'u2', admin)).ok).toBe(false);
  });
});

describe('検索', () => {
  async function seed() {
    const a = await book('9784003101018', '吾輩は猫である'), b = await book('9784101010014', 'こころ');
    await db.prepare("UPDATE manifestations SET authors='夏目漱石; 他' WHERE id=?").bind(a).run();
    await registerItem(db, a, 1, null, null); await registerItem(db, b, 2, null, null);
    const wish = await book('9784000000001', '未所蔵の本'); void wish;
  }
  const run = async (qs: string) => { const q = parseQuery(new URL('http://x/catalog?' + qs)); const s = buildSearch(q); return (await db.prepare(`SELECT m.title FROM manifestations m WHERE ${s.where} ORDER BY ${s.order}`).bind(...s.binds).all<{ title: string }>()).results.map((r) => r.title); };
  it('所蔵のない書誌(気になった本のみ)は出ない', async () => { await seed(); expect(await run('q=未所蔵')).toEqual([]); });
  it('書名・著者・ISBN', async () => { await seed(); expect(await run('q=猫')).toEqual(['吾輩は猫である']); expect((await run('q=夏目')).length).toBe(2); expect(await run('author=他')).toEqual(['吾輩は猫である']); expect(await run('q=4-10-101001-3')).toEqual(['こころ']); });
  it('AND/OR', async () => { await seed(); expect(await run('q=猫+こころ&op=and')).toEqual([]); expect((await run('q=猫+こころ&op=or')).length).toBe(2); });
  it('貸出可能のみ', async () => { await seed(); await loanItem(db, 1, 'u1', admin); expect(await run('q=&avail=1')).toEqual(['こころ']); });
  it('LIKEの特殊文字をエスケープ', async () => { await seed(); expect(await run('q=%25')).toEqual([]); });
});

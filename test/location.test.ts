import { describe, it, expect } from 'vitest';
import { setLocation } from '../src/lib/location';
import { makeDb } from './d1shim';

const by = { id: 'adm', role: 'admin' } as any;
describe('所蔵場所の変更', () => {
  it('まとめて移動し、未割り当てに戻せる。除籍や未登録は失敗にする', async () => {
    const { db } = makeDb();
    await db.prepare("INSERT INTO users(id,display_name,role,card_id) VALUES('adm','a','admin','UAAAAAAAAAAA')").run();
    await db.prepare("INSERT INTO shelves(id,kind,number,tiers) VALUES('s','本棚','1',3)").run();
    for (const [id, n, st] of [['a', 1, 'available'], ['b', 2, 'available'], ['c', 3, 'withdrawn']] as const)
      await db.prepare('INSERT INTO items(id,control_number,status) VALUES(?,?,?)').bind(id, n, st).run();
    const where = async () => (await db.prepare('SELECT shelf_id,tier FROM items ORDER BY control_number').all<any>()).results.map((r) => `${r.shelf_id}:${r.tier}`);
    const r = await setLocation(db, [1, 2, 3, 9], 's:2', by);
    expect(r.ok && r.results.map((x) => x.ok)).toEqual([true, true, false, false]);
    expect(await where()).toEqual(['s:2', 's:2', 'null:null']);
    await setLocation(db, [1], 'none', by);
    expect((await where())[0]).toBe('null:null');
    expect((await setLocation(db, [2], 's:4', by)).ok).toBe(false);
    expect((await setLocation(db, [2], '', by)).ok).toBe(false);
  });
});

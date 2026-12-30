import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error 型定義のない配置用スクリプト
import { planMove, copyDatabase, markSql } from '../scripts/move-db.mjs';

const list = JSON.stringify([{ uuid: 'old', name: 'opac' }, { uuid: 'new', name: 'opac-apac' }]);
function setup() {
  const dbs: Record<string, DatabaseSync> = { old: new DatabaseSync(':memory:'), new: new DatabaseSync(':memory:') };
  const SQL = 'CREATE TABLE users(id TEXT); INSERT INTO users VALUES(\'a\'),(\'b\');';
  dbs.old!.exec(SQL);
  const deps = (dump = SQL) => ({ query: (d: string, q: string) => dbs[d]!.prepare(q).all(), exportOld: () => {}, importNew: () => dbs.new!.exec(dump), log: () => {} });
  return { dbs, deps, SQL };
}

describe('D1の地域移動', () => {
  it('新しいDBがないとき・関係ないDBを指すときは何もしない', () => {
    expect(planMove(JSON.stringify([{ uuid: 'old', name: 'opac' }]), 'old')).toBeNull();
    expect(planMove(list, 'other')).toBeNull();
    expect(planMove(list, 'old')).toEqual({ from: 'old', to: 'new' });
    expect(planMove(list, 'new')).toEqual({ from: 'old', to: 'new' });
    expect(planMove(JSON.stringify([{ uuid: 'new', name: 'opac-apac' }]), null)).toEqual({ from: null, to: 'new' });
  });
  it('一度だけコピーし、印を付けたあとはコピーしない', () => {
    const t = setup();
    expect(copyDatabase(t.deps())).toBe('copied');
    t.dbs.new!.exec(markSql);
    expect(copyDatabase({ ...t.deps(), importNew: () => { throw new Error('呼ばれない'); } })).toBe('done');
  });
  it('件数が合わないとき・印のない中身があるときは中止する', () => {
    const t = setup();
    expect(() => copyDatabase(t.deps('CREATE TABLE users(id TEXT); INSERT INTO users VALUES(\'a\');'))).toThrow('件数が一致しません');
    expect(() => copyDatabase(t.deps())).toThrow('空ではなく');
  });
});

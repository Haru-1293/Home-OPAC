// node:sqlite を D1Database 互換の最小インタフェースで包む(統合テスト用)
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

class Stmt {
  constructor(private db: DatabaseSync, public sql: string, public params: any[] = []) {}
  bind(...p: any[]) { return new Stmt(this.db, this.sql, p.map((x) => (x === undefined ? null : x))); }
  private st() { return this.db.prepare(this.sql); }
  async first<T>(): Promise<T | null> { return (this.st().get(...this.params) as T) ?? null; }
  async all<T>() { return { results: this.st().all(...this.params) as T[], success: true, meta: {} }; }
  async run() { const r = this.st().run(...this.params); return { success: true, meta: { changes: Number(r.changes) } }; }
  runSync() { if (/^\s*(SELECT|PRAGMA)\b|\bRETURNING\b/i.test(this.sql)) { const rows = this.st().all(...this.params); return { success: true, results: rows, meta: { changes: /\bRETURNING\b/i.test(this.sql) ? rows.length : 0 } }; } const r = this.st().run(...this.params); return { success: true, meta: { changes: Number(r.changes) } }; }
}
export function makeDb() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  for (const f of readdirSync(join(process.cwd(), 'migrations')).filter((x) => x.endsWith('.sql')).sort()) raw.exec(readFileSync(join(process.cwd(), 'migrations', f), 'utf8'));
  const db = {
    prepare: (sql: string) => new Stmt(raw, sql),
    // D1のbatchはトランザクション。失敗時はロールバック
    async batch(stmts: Stmt[]) {
      raw.exec('BEGIN');
      try { const out = stmts.map((s) => s.runSync()); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; }
    },
  };
  return { db: db as unknown as D1Database, raw };
}

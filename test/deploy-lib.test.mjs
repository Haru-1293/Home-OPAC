import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { collect, render, findDbId } from '../scripts/deploy-lib.mjs';

const tpl = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');

describe('ビルド変数の収集', () => {
  it('変数とシークレットを分離し、空値は無視、APP_NAMEは既定値', () => {
    const r = collect({ GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsec', SECRET_KEY: 'x'.repeat(32), MS_TENANT: '  ', UNRELATED: 'zzz' });
    expect(r.vars).toEqual({ APP_NAME: '私の図書室', GOOGLE_CLIENT_ID: 'gid' });
    expect(Object.keys(r.secrets).sort()).toEqual(['GOOGLE_CLIENT_SECRET', 'SECRET_KEY']);
    expect(r.missingSecrets).toEqual(['MS_CLIENT_SECRET', 'GOOGLE_BOOKS_API_KEY']);
  });
  it('シークレットは設定ファイルに現れない', () => {
    const { vars } = collect({ SECRET_KEY: 'topsecret-topsecret-1', GOOGLE_CLIENT_SECRET: 'sss-secret', GOOGLE_CLIENT_ID: 'gid' });
    const out = render(tpl, { vars });
    expect(out).not.toContain('topsecret'); expect(out).not.toContain('sss-secret'); expect(out).toContain('GOOGLE_CLIENT_ID = "gid"');
  });
  it('不正値は拒否', () => {
    expect(() => collect({ PUBLIC_BASE_URL: 'http://insecure.example.com' })).toThrow();
    expect(() => collect({ PUBLIC_BASE_URL: 'https://a.example.com/path' })).toThrow();
    expect(() => collect({ BOOTSTRAP_ADMIN_EMAIL: 'not-mail' })).toThrow();
    expect(() => collect({ MS_TENANT: 'a b' })).toThrow();
    expect(() => collect({ APP_NAME: 'a\nb' })).toThrow();
    expect(() => collect({ SECRET_KEY: 'short' })).toThrow();
  });
  it('TOMLインジェクションになる文字列はエスケープされる', () => {
    const { vars } = collect({ APP_NAME: 'x"\n[evil]' .replace('\n', ' ') });
    const out = render(tpl, { vars });
    expect(out).toContain('APP_NAME = "x\\" [evil]"'); expect(out.split('\n').filter((l) => l.trim() === '[evil]')).toEqual([]);
  });
});
describe('設定の生成', () => {
  it('database_id: 指定あり→行を挿入 / なし→自動作成に任せる', () => {
    const { vars } = collect({});
    expect(render(tpl, { vars, d1Id: 'abc-123' })).toMatch(/^database_id = "abc-123"$/m);
    const none = render(tpl, { vars });
    expect(none).not.toMatch(/^database_id/m); expect(none).not.toContain('# D1_DATABASE_ID');
  });
  it('DB名・Worker名の上書き、BUILD VARSブロックは1つだけ', () => {
    const { vars } = collect({ BOOTSTRAP_ADMIN_EMAIL: 'me@example.com' });
    const out = render(tpl, { vars, d1Name: 'home-lib', workerName: 'my-lib' });
    expect(out).toMatch(/^database_name = "home-lib"$/m); expect(out).toMatch(/^name = "my-lib"$/m);
    expect(out.match(/\[vars\]/g)).toHaveLength(1); expect(out).toContain('BOOTSTRAP_ADMIN_EMAIL = "me@example.com"');
  });
  it('目印がないテンプレートはエラー', () => { expect(() => render('name = "x"', { vars: {} })).toThrow(); });
  it('d1 list の結果からIDを探す', () => {
    expect(findDbId(JSON.stringify([{ name: 'a', uuid: '1' }, { name: 'opac', uuid: '2' }]), 'opac')).toBe('2');
    expect(findDbId('[]', 'opac')).toBeNull(); expect(findDbId('garbage', 'opac')).toBeNull();
  });
});

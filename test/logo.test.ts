import { describe, it, expect, vi } from 'vitest';
import { makeDb } from './d1shim';
import worker from '../src/index';
import { sha256Hex } from '../src/lib/crypto';

vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
const ORIGIN = 'https://lib.example';
const png = (w: number, h: number) => { const b = new Uint8Array(64); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); const v = new DataView(b.buffer); v.setUint32(16, w); v.setUint32(20, h); return b; };

async function setup() {
  const { db, raw } = makeDb();
  const env: any = { DB: db, APP_NAME: 'テスト図書室', SECRET_KEY: 'test-secret-key-0123456789' };
  raw.exec("INSERT INTO users(id,display_name,role,status,card_id) VALUES('adm','管理','admin','active','UADM'); INSERT INTO identities(id,user_id,iss,sub,provider) VALUES('i1','adm','iss','a','google');");
  raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,'adm','tok','2999-01-01 00:00:00')").run(await sha256Hex('s'));
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(ORIGIN + path, { ...init, headers: { cookie: 'sid=s', origin: ORIGIN, ...(init.headers as any) } }), env, { waitUntil() {}, passThroughOnException() {} } as any);
  const upload = (bytes: Uint8Array | null) => { const f = new FormData(); f.set('_csrf', 'tok'); if (bytes) f.set('file', new File([bytes], 'l.png', { type: 'image/png' })); else f.set('clear', '1'); return call('/admin/settings/logo', { method: 'POST', body: f }); };
  const html = async () => (await call('/')).text();
  return { call, upload, html };
}

describe('サイトロゴ', () => {
  it('ヘッダーに出て、差し替えと標準に戻すができる', async () => {
    const t = await setup();
    expect(await t.html()).toContain('<img src="/icons/icon.svg" alt="" width="32"');
    await t.upload(png(512, 512));
    const html = await t.html(), url = /src="(\/logo\?v=\d+)"/.exec(html)?.[1];
    expect(url).toBeTruthy();
    const res = await t.call(url!);
    expect([res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual(['image/png', 'public, max-age=31536000, immutable']);
    expect((await res.arrayBuffer()).byteLength).toBe(64);
    expect(((await (await t.call('/manifest.webmanifest')).json()) as any).icons).toEqual([{ src: url, sizes: '512x512', type: 'image/png', purpose: 'any' }]);
    await t.upload(null);
    expect(await t.html()).not.toContain('/logo?v=');
  });
  it('正方形でないPNGや画像以外は受け付けない', async () => {
    const t = await setup();
    for (const bad of [png(512, 300), png(100, 100), new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')]) await t.upload(bad);
    expect(await t.html()).not.toContain('/logo?v=');
  });
});

import { describe, it, expect, vi, afterEach } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { makeDb } from './d1shim';
import worker from '../src/index';
import { clientKey } from '../src/lib/ratelimit';
import { startOidc } from '../src/lib/auth';
import { sha256Hex } from '../src/lib/crypto';

vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
afterEach(() => vi.unstubAllGlobals());

const app = { request: async (url: string, init: RequestInit, env: any) => worker.fetch(new Request(url, init), env, { waitUntil() {}, passThroughOnException() {} } as any) };
const ORIGIN = 'https://lib.example';
function setup(extra: Record<string, string> = {}) {
  const { db, raw } = makeDb();
  const env: any = { DB: db, APP_NAME: 't', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', SECRET_KEY: 'test-secret-key-0123456789', BOOTSTRAP_ADMIN_EMAIL: 'a@example.com', ...extra };
  return { env, raw };
}
/** トークンと公開鍵の応答を差し替え、start で発行された nonce の IDトークンを返す */
async function fakeGoogle(nonce: string) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  const id_token = await new SignJWT({ email: 'a@example.com', email_verified: true, nonce }).setProtectedHeader({ alg: 'RS256', kid: 'k' })
    .setIssuer('https://accounts.google.com').setAudience('cid').setSubject('s1').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  vi.stubGlobal('fetch', vi.fn(async (u: any) => Response.json(String(u).includes('certs') ? { keys: [jwk] } : { id_token })));
}

describe('OAuth の state は開始したブラウザに紐づく(ログインCSRF対策)', () => {
  it('開始していないブラウザがコールバックを開いてもログインしない。開始したブラウザはログインできる', async () => {
    const { env, raw } = setup();
    const start = await app.request(`${ORIGIN}/auth/start/google`, {}, env);
    const authUrl = new URL(start.headers.get('location')!), state = authUrl.searchParams.get('state')!;
    const cookie = (start.headers.get('set-cookie') || '').split(';')[0]!;
    await fakeGoogle(authUrl.searchParams.get('nonce')!);
    const cb = `${ORIGIN}/auth/callback?code=c&state=${state}`;
    const other = await app.request(cb, {}, env);
    expect(other.headers.get('set-cookie') || '').not.toContain('sid=');
    const same = await app.request(cb, { headers: { cookie } }, env);
    expect(same.headers.get('set-cookie') || '').toContain('sid=');
  });
  it('PUBLIC_BASE_URL と違うホストで開始した場合は正規のホストへ移してから始める', async () => {
    const { env } = setup({ PUBLIC_BASE_URL: ORIGIN });
    const r = await app.request('https://other.example/auth/start/google?return=%2Fcatalog', {}, env);
    expect(r.headers.get('location')).toBe(`${ORIGIN}/auth/start/google?return=%2Fcatalog`);
  });
});

describe('TSVエクスポート', () => {
  it('表計算ソフトで数式になる値は先頭に引用符を付ける', async () => {
    const { env, raw } = setup();
    raw.exec("INSERT INTO manifestations(id,isbn13,title,authors,publisher,source) VALUES('m1','9784003101018','=HYPERLINK(\"http://x\",\"a\")','@SUM(1)','p','t')");
    raw.exec("INSERT INTO items(id,control_number,manifestation_id) VALUES('i1',1,'m1')");
    const body = await (await app.request(`${ORIGIN}/catalog/export.tsv`, {}, env)).text();
    expect(body).toContain("\t'=HYPERLINK");
    expect(body).toContain("\t'@SUM(1)\t");
  });
});

describe('応答ヘッダー', () => {
  it('https では HSTS を付ける', async () => {
    const { env } = setup();
    expect((await app.request(`${ORIGIN}/catalog/ndc.json`, {}, env)).headers.get('strict-transport-security')).toBeTruthy();
  });
});

describe('管理者招待のURL(トークン)を残さない', () => {
  it('送信ログの本文にもリダイレクト先のURLにも含めない', async () => {
    const { env, raw } = setup();
    raw.exec("INSERT INTO users(id,display_name,role,status,card_id) VALUES('adm','a','admin','active','UAAA')");
    raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,'adm','tok','2999-01-01 00:00:00')").run(await sha256Hex('s'));
    const r = await app.request(`${ORIGIN}/admin/invites/admin`, { method: 'POST', headers: { cookie: 'sid=s', origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: '_csrf=tok&email=b%40example.com' }, env);
    expect(r.headers.get('location') || '').not.toContain('token');
    expect(await r.text()).toContain('/invite/admin?token='); // メール未設定なので画面に一度だけ表示
    expect(JSON.stringify(raw.prepare('SELECT * FROM mail_log').all())).not.toContain('token=');
  });
});

const count = (raw: any, t: string) => raw.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n as number;

describe('大量アクセス対策', () => {
  it('ログイン前の操作はDBに書き込まない', async () => {
    const { env, raw } = setup();
    for (let i = 0; i < 5; i++) {
      expect((await app.request(`${ORIGIN}/auth/start/google`, {}, env)).status).toBe(302);
      const r = await app.request(`${ORIGIN}/passkeys/login/options`, { method: 'POST' }, env);
      expect((await r.json() as any).ok).toBe(true);
    }
    expect([count(raw, 'oauth_states'), count(raw, 'webauthn_challenges')]).toEqual([0, 0]);
  });
  it('上限を超えたら 429 を返す。ログイン中の通常ページは制限しない', async () => {
    const deny = { limit: vi.fn(async () => ({ success: false })) };
    const { env, raw } = setup();
    Object.assign(env, { RL_AUTH: deny, RL_ALL: deny, RL_SEARCH: deny });
    for (const p of ['/', '/catalog', '/auth/start/google']) expect((await app.request(ORIGIN + p, {}, env)).status).toBe(429);
    const pk = await app.request(`${ORIGIN}/passkeys/login/options`, { method: 'POST' }, env);
    expect(pk.status).toBe(429);
    expect((await pk.json() as any).ok).toBe(false);
    raw.exec("INSERT INTO users(id,display_name,role,status,card_id) VALUES('u','a','member','active','UAAA')");
    raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,'u','tok','2999-01-01 00:00:00')").run(await sha256Hex('s'));
    expect((await app.request(`${ORIGIN}/catalog`, { headers: { cookie: 'sid=s' } }, env)).status).toBe(200);
  });
  it('IPv6 は /64 でまとめる', () => {
    expect(clientKey('2001:db8:1:2:aaaa::1')).toBe(clientKey('2001:0db8:0001:0002::ffff'));
    expect(clientKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(clientKey('203.0.113.5')).toBe('203.0.113.5');
  });
});

describe('画面の通知欄', () => {
  it('URLのパラメータは表示せず、サーバーが発行したクッキーだけを1回表示する', async () => {
    const { env } = setup();
    for (const p of ['/login?e=FAKE-NOTICE', '/?m=FAKE-NOTICE', '/catalog?m=FAKE-NOTICE&e=FAKE-NOTICE'])
      expect(await (await app.request(ORIGIN + p, {}, env)).text()).not.toMatch(/class="flash[^>]*>FAKE-NOTICE/);
    const back = await app.request(`${ORIGIN}/auth/callback?error=x`, {}, env);
    expect(back.headers.get('location')).toBe('/login');
    const cookie = back.headers.get('set-cookie')!.split(';')[0]!;
    const page = await app.request(`${ORIGIN}/login`, { headers: { cookie } }, env);
    expect(await page.text()).toContain('認証が完了しませんでした');
    expect(page.headers.get('set-cookie')).toMatch(/^flash=;/);
  });
});

describe('暗号化クッキー', () => {
  it('鍵が何も設定されていなければ開始しない', async () => {
    const { env } = setup();
    delete env.SECRET_KEY;
    await expect(startOidc(env, ORIGIN, 'google', { purpose: 'login' })).resolves.toBeTruthy();
    env.GOOGLE_CLIENT_SECRET = '';
    await expect(startOidc(env, ORIGIN, 'google', { purpose: 'login' })).rejects.toThrow();
  });
});

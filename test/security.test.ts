import { describe, it, expect, vi, afterEach } from 'vitest';
import { Hono } from 'hono';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { makeDb } from './d1shim';
import { sessionMw, csrfMw } from '../src/middleware';
import { pub } from '../src/routes/public';
import { admin2 } from '../src/routes/admin2';
import { sha256Hex } from '../src/lib/crypto';

vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
afterEach(() => vi.unstubAllGlobals());

const app = new Hono<any>();
app.use('*', sessionMw); app.use('*', csrfMw); app.route('/', pub); app.route('/', admin2);
const ORIGIN = 'https://lib.example';
function setup(extra: Record<string, string> = {}) {
  const { db, raw } = makeDb();
  const env: any = { DB: db, APP_NAME: 't', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec', BOOTSTRAP_ADMIN_EMAIL: 'a@example.com', ...extra };
  return { env, raw };
}
/** トークンと公開鍵の応答を差し替え、start で発行された nonce の IDトークンを返す */
async function fakeGoogle(raw: any) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  const nonce = raw.prepare('SELECT nonce FROM oauth_states').get().nonce;
  const id_token = await new SignJWT({ email: 'a@example.com', email_verified: true, nonce }).setProtectedHeader({ alg: 'RS256', kid: 'k' })
    .setIssuer('https://accounts.google.com').setAudience('cid').setSubject('s1').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  vi.stubGlobal('fetch', vi.fn(async (u: any) => Response.json(String(u).includes('certs') ? { keys: [jwk] } : { id_token })));
}

describe('OAuth の state は開始したブラウザに紐づく(ログインCSRF対策)', () => {
  it('開始していないブラウザがコールバックを開いてもログインしない。開始したブラウザはログインできる', async () => {
    const { env, raw } = setup();
    const start = await app.request(`${ORIGIN}/auth/start/google`, {}, env);
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const cookie = (start.headers.get('set-cookie') || '').split(';')[0]!;
    await fakeGoogle(raw);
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

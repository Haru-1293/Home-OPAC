import { Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import type { AppEnv } from '../env';
import { requireUser } from '../middleware';
import { flashRedirect, setFlash } from '../lib/flash';
import { createSession, SESSION_TTL_MS } from '../lib/auth';
import { registrationOptions, verifyRegistration, loginOptions, verifyLogin, loginMethodCount } from '../lib/passkey';
import { audit } from '../lib/db';

export const passkey = new Hono<AppEnv>();
const fail = (c: any, e: unknown, code = 400) => c.json({ ok: false, error: e instanceof Error ? e.message : '失敗しました' }, code);

// 登録(ログイン中のみ。CSRFトークンはミドルウェアで検証)
passkey.post('/passkeys/register/options', requireUser, async (c) => {
  try { return c.json({ ok: true, ...(await registrationOptions(c.env, c.req.url, c.get('user')!)) }); } catch (e) { return fail(c, e); }
});
passkey.post('/passkeys/register/verify', requireUser, async (c) => {
  const b = await c.req.json<{ challengeId: string; response: any; name?: string }>().catch(() => null);
  if (!b?.response || !b.challengeId) return fail(c, new Error('不正な要求です'));
  try { await verifyRegistration(c.env, c.req.url, c.get('user')!, b.challengeId, b.response, String(b.name ?? '')); setFlash(c, 'パスキーを追加しました'); return c.json({ ok: true }); }
  catch (e) { return fail(c, e instanceof Error && /^[\u3000-\u9fff]/.test(e.message) ? e : new Error('パスキーを登録できませんでした')); }
});
// ログイン(未ログインで利用)
passkey.post('/passkeys/login/options', async (c) => {
  try { return c.json({ ok: true, ...(await loginOptions(c.env, c.req.url)) }); } catch (e) { return fail(c, e); }
});
passkey.post('/passkeys/login/verify', async (c) => {
  const b = await c.req.json<{ challengeId: string; response: any; return?: string }>().catch(() => null);
  if (!b?.response || !b.challengeId) return fail(c, new Error('不正な要求です'));
  try {
    const userId = await verifyLogin(c.env, c.req.url, b.challengeId, b.response);
    const { sid } = await createSession(c.env.DB, userId, c.req.header('user-agent') ?? null);
    setCookie(c, 'sid', sid, { httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', path: '/', maxAge: SESSION_TTL_MS / 1000 });
    await audit(c.env.DB, userId, 'login', 'passkey');
    const ret = typeof b.return === 'string' && b.return.startsWith('/') && !b.return.startsWith('//') && !b.return.startsWith('/\\') && !/[\r\n]/.test(b.return) ? b.return : '/';
    return c.json({ ok: true, redirect: ret });
  } catch (e) { return fail(c, e instanceof Error && /^[\u3000-\u9fff]/.test(e.message) ? e : new Error('パスキーでログインできませんでした'), 401); }
});

// 管理(名前変更・削除)
passkey.post('/my-library/passkeys/:id/rename', requireUser, async (c) => {
  const f = await c.req.parseBody(); const u = c.get('user')!;
  await c.env.DB.prepare('UPDATE passkeys SET name=? WHERE id=? AND user_id=?').bind(String(f.name ?? '').trim().slice(0, 40) || 'パスキー', c.req.param('id'), u.id).run();
  return flashRedirect(c, '/my-library#settings', '名前を変更しました');
});
passkey.post('/my-library/passkeys/:id/delete', requireUser, async (c) => {
  const u = c.get('user')!;
  if ((await loginMethodCount(c.env.DB, u.id)) <= 1) return flashRedirect(c, '/my-library#settings', undefined, '最後のログイン手段は削除できません');
  await c.env.DB.prepare('DELETE FROM passkeys WHERE id=? AND user_id=?').bind(c.req.param('id'), u.id).run();
  await audit(c.env.DB, u, 'passkey_delete', c.req.param('id').slice(0, 12));
  return flashRedirect(c, '/my-library#settings', 'パスキーを削除しました');
});

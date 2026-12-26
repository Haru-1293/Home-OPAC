/**
 * 画面上部の通知。URLのパラメータから読むと、細工したリンクで任意の文章を表示できるため、
 * サーバーが発行する短命のクッキーで受け渡す。
 */
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from '../env';

const NAME = 'flash';
const cut = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 300) : undefined);

export function setFlash(c: Context<any>, ok?: string, err?: string) {
  setCookie(c, NAME, JSON.stringify({ ok: cut(ok), err: cut(err) }), { httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', path: '/', maxAge: 60 });
}
export function flashRedirect(c: Context<any>, path: string, ok?: string, err?: string) {
  if (ok || err) setFlash(c, ok, err);
  return c.redirect(path);
}
export const flashMw: MiddlewareHandler<AppEnv> = async (c, next) => {
  const raw = getCookie(c, NAME);
  let flash: AppEnv['Variables']['flash'] = {};
  if (raw) try { const j = JSON.parse(raw); flash = { ok: cut(j.ok), err: cut(j.err) }; } catch { /* 壊れた値は無視 */ }
  c.set('flash', flash);
  await next();
  // HTMLを表示したら消す(同時に読まれる書影やJSONでは消費しない)
  if (raw !== undefined && c.res.status !== 302 && (c.res.headers.get('content-type') || '').includes('text/html')) deleteCookie(c, NAME, { path: '/' });
};

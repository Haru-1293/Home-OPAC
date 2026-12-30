import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppEnv } from './env';
import { loadSession } from './lib/auth';
import { refreshLogo } from './lib/logo';
import { timingSafeEqual } from './lib/crypto';

export const sessionMw: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set('user', null); c.set('csrf', ''); c.set('sessionHash', null);
  const sid = getCookie(c, 'sid'), path = new URL(c.req.url).pathname;
  // ページの描画に使うロゴの版は、ログイン確認と同時に読む(画像の読み込みでは不要)
  const [s] = await Promise.all([sid ? loadSession(c.env.DB, sid) : null, path === '/logo' || path.startsWith('/cover/') ? null : refreshLogo(c.env.DB)]);
  if (sid) { if (s) { c.set('user', s.user); c.set('csrf', s.csrf); c.set('sessionHash', s.hash); } }
  await next();
  const h = c.res.headers;
  h.set('x-content-type-options', 'nosniff'); h.set('referrer-policy', 'same-origin'); h.set('x-frame-options', 'DENY');
  if (!h.has('content-security-policy') && (h.get('content-type') || '').includes('text/html'))
    h.set('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https://ndlsearch.ndl.go.jp; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://accounts.google.com https://login.microsoftonline.com");
  if (new URL(c.req.url).protocol === 'https:') h.set('strict-transport-security', 'max-age=31536000');
  // ログイン中の画面は保存させない。書影は個人情報ではないので、ブラウザに保存させて毎回の読み込みを省く
  if (c.get('user') && path !== '/logo') {
    if (!path.startsWith('/cover/')) h.set('cache-control', 'private, no-store');
    else h.set('cache-control', (h.get('cache-control') || 'no-store').replace('public', 'private'));
  }
};

/** 状態変更リクエストのCSRF検証: Origin(同一オリジン) + セッション紐付けトークン */
export const csrfMw: MiddlewareHandler<AppEnv> = async (c, next) => {
  const m = c.req.method;
  if (m === 'POST' || m === 'PUT' || m === 'DELETE' || m === 'PATCH') {
    const origin = c.req.header('origin');
    const self = new URL(c.req.url).origin;
    const base = c.env.PUBLIC_BASE_URL ? new URL(c.env.PUBLIC_BASE_URL).origin : self;
    if (origin && origin !== self && origin !== base) return c.text('不正なリクエスト(origin)', 403);
    if (c.get('user')) {
      let tok = c.req.header('x-csrf-token') ?? '';
      if (!tok) { const ct = c.req.header('content-type') || ''; if (ct.includes('form')) { const f = await c.req.parseBody(); tok = String(f['_csrf'] ?? ''); } }
      if (!tok || !timingSafeEqual(tok, c.get('csrf'))) return c.text('不正なリクエスト(CSRFトークン)', 403);
    }
  }
  await next();
};

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get('user')) { const u = new URL(c.req.url); return c.redirect('/login?return=' + encodeURIComponent(u.pathname + u.search)); }
  await next();
};
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const u = c.get('user');
  if (!u) { const x = new URL(c.req.url); return c.redirect('/login?return=' + encodeURIComponent(x.pathname + x.search)); }
  if (u.role !== 'admin') return c.text('この操作には管理者権限が必要です', 403);
  await next();
};

/**
 * 大量アクセス対策。Workers の Rate Limiting バインディング(wrangler.toml の [[ratelimits]])を使う。
 * 回数はCloudflareの拠点ごとの概算。バインディングが無い環境や失敗時は通す。
 */
import type { MiddlewareHandler } from 'hono';
import type { AppEnv, RateLimiter } from '../env';

/** 送信元ごとのキー。IPv6は1回線に/64が割り当てられるので先頭4組でまとめる */
export function clientKey(ip: string | undefined): string {
  if (!ip) return 'unknown';
  if (!ip.includes(':')) return ip;
  const [head = '', tail] = ip.split('::');
  const a = head ? head.split(':') : [], b = tail ? tail.split(':') : [];
  const full = tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return full.slice(0, 4).map((x) => x.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

async function over(rl: RateLimiter | undefined, key: string): Promise<boolean> {
  if (!rl) return false;
  try { return !(await rl.limit({ key })).success; } catch (e) { console.warn('rate limit', e); return false; }
}

export const limitMw: MiddlewareHandler<AppEnv> = async (c, next) => {
  const path = new URL(c.req.url).pathname, key = clientKey(c.req.header('cf-connecting-ip'));
  let blocked = false;
  // ログイン関係はログイン状態にかかわらず数える
  if (/^\/(auth|passkeys\/login|invite)\//.test(path)) blocked = await over(c.env.RL_AUTH, key);
  // それ以外は未ログインのアクセスだけを制限する(蔵書検索は全件を読むので別枠でも数える)
  else if (!c.get('user')) blocked = (path.startsWith('/catalog') && await over(c.env.RL_SEARCH, key)) || await over(c.env.RL_ALL, key);
  if (!blocked) return next();
  const msg = 'アクセスが集中しています。1分ほど待ってからやり直してください';
  c.header('retry-after', '60');
  return path.startsWith('/passkeys/') ? c.json({ ok: false, error: msg }, 429) : c.text(msg, 429);
};

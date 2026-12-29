import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { Bindings, SessionUser } from '../env';
import { addMs, audit, getSetting, ts } from './db';
import { randomToken, sha256Hex, sha256B64url, uuid, encryptJson, decryptJson } from './crypto';

export const SESSION_TTL_MS = 14 * 24 * 3600_000;
export const STATE_TTL_MS = 10 * 60_000;
export const ADMIN_INVITE_TTL_MS = 24 * 3600_000; // 暫定24時間
const MS_CONSUMER_TID = '9188040d-6c67-4c5b-b112-36a304b66dad';

export type ProviderId = 'google' | 'microsoft';
interface ProviderCfg { id: ProviderId; label: string; authUrl: string; tokenUrl: string; jwksUrl: string; clientId: string; clientSecret: string; scope: string; issuerOk: (iss: string, c: JWTPayload) => boolean; }

export function providerConfig(env: Bindings, id: ProviderId): ProviderCfg | null {
  if (id === 'google') {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
    return { id, label: 'Google', authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token', jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs', clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, scope: 'openid email profile', issuerOk: (iss) => iss === 'https://accounts.google.com' || iss === 'accounts.google.com' };
  }
  if (!env.MS_CLIENT_ID || !env.MS_CLIENT_SECRET) return null;
  const tenant = env.MS_TENANT || 'common';
  return { id, label: 'Microsoft', authUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`, tokenUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, jwksUrl: `https://login.microsoftonline.com/${tenant}/discovery/v2.0/keys`, clientId: env.MS_CLIENT_ID, clientSecret: env.MS_CLIENT_SECRET, scope: 'openid email profile',
    // マルチテナントでは issuer がテナント毎に異なる。tid クレームと整合する形式のみ許可
    issuerOk: (iss, c) => typeof c.tid === 'string' && iss === `https://login.microsoftonline.com/${c.tid}/v2.0` };
}
export function enabledProviders(env: Bindings): { id: ProviderId; label: string }[] {
  return (['google', 'microsoft'] as ProviderId[]).filter((p) => providerConfig(env, p)).map((p) => ({ id: p, label: p === 'google' ? 'Google' : 'Microsoft' }));
}

export function baseUrl(env: Bindings, reqUrl: string): string {
  return (env.PUBLIC_BASE_URL || new URL(reqUrl).origin).replace(/\/$/, '');
}
/** 同一オリジン内の相対パスのみ許可(オープンリダイレクト対策) */
export function safeReturn(p: string | null | undefined): string {
  if (!p || !p.startsWith('/') || p.startsWith('//') || p.startsWith('/\\') || /[\r\n]/.test(p)) return '/';
  return p;
}

// ---- セッション ----
export async function createSession(db: D1Database, userId: string, ua: string | null): Promise<{ sid: string; csrf: string }> {
  const sid = randomToken(32), csrf = randomToken(24);
  await db.prepare('INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at,user_agent) VALUES(?,?,?,?,?)')
    .bind(await sha256Hex(sid), userId, csrf, addMs(SESSION_TTL_MS), ua?.slice(0, 200) ?? null).run();
  return { sid, csrf };
}
export async function loadSession(db: D1Database, sid: string): Promise<{ user: SessionUser; csrf: string; hash: string } | null> {
  const hash = await sha256Hex(sid);
  const r = await db.prepare(`SELECT s.csrf_token, u.id, u.display_name, u.email, u.role, u.card_id, u.status,
    (SELECT COUNT(*) FROM notifications n WHERE n.user_id=u.id AND n.read_at IS NULL) unread
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id_hash=? AND s.expires_at>datetime('now')`).bind(hash)
    .first<{ csrf_token: string; id: string; display_name: string; email: string | null; role: 'member' | 'admin'; card_id: string; status: string; unread: number }>();
  if (!r || r.status !== 'active') return null;
  return { hash, csrf: r.csrf_token, user: { id: r.id, displayName: r.display_name, email: r.email, role: r.role, cardId: r.card_id, unread: r.unread } };
}
export async function destroySession(db: D1Database, hash: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE id_hash=?').bind(hash).run();
}

// ---- OIDC ----
export interface StartOpts { purpose: 'login' | 'link' | 'admin_invite'; userId?: string; inviteCode?: string; adminTokenHash?: string; returnTo?: string; }
/**
 * ログイン前の一時データ(state・PKCE・パスキーのチャレンジ)は、DBに書かず暗号化してブラウザ側に持たせる。
 * 誰でも何度でも呼べる操作でDBの書き込み上限を使い切れないようにするため。
 */
export function sealKey(env: Bindings): string {
  // SECRET_KEY 未設定でもログインできなくならないよう、OAuthのシークレットを代わりに使う(空の鍵は使わない)
  const k = env.SECRET_KEY || env.GOOGLE_CLIENT_SECRET || env.MS_CLIENT_SECRET;
  if (!k) throw new Error('暗号鍵(SECRET_KEY)が設定されていません');
  return 'login-state:' + k;
}
interface PendingAuth { state: string; nonce: string; verifier: string; provider: ProviderId; purpose: string; userId: string | null; inviteCode: string | null; adminTokenHash: string | null; returnTo: string; exp: number }

export async function startOidc(env: Bindings, reqUrl: string, provider: ProviderId, o: StartOpts): Promise<{ url: string; state: string; sealed: string }> {
  const cfg = providerConfig(env, provider);
  if (!cfg) throw new Error('このログイン方法は設定されていません');
  const state = randomToken(24), nonce = randomToken(16), verifier = randomToken(48);
  const ret = safeReturn(o.returnTo);
  // クッキーの上限(4KB)に収める
  const pending: PendingAuth = { state, nonce, verifier, provider, purpose: o.purpose, userId: o.userId ?? null, inviteCode: o.inviteCode?.slice(0, 64) ?? null, adminTokenHash: o.adminTokenHash ?? null, returnTo: ret.length > 1000 ? '/' : ret, exp: Date.now() + STATE_TTL_MS };
  const sealed = await encryptJson(sealKey(env), pending);
  const u = new URL(cfg.authUrl);
  u.search = new URLSearchParams({ client_id: cfg.clientId, response_type: 'code', redirect_uri: baseUrl(env, reqUrl) + '/auth/callback', scope: cfg.scope, state, nonce,
    code_challenge: await sha256B64url(verifier), code_challenge_method: 'S256', ...(provider === 'google' ? { prompt: 'select_account' } : { prompt: 'select_account' }) }).toString();
  return { url: u.toString(), state, sealed };
}

export interface Claims { iss: string; sub: string; email: string | null; emailVerified: boolean; name: string | null; provider: ProviderId; }
export type CallbackResult = { claims: Claims; purpose: string; userId: string | null; inviteCode: string | null; adminTokenHash: string | null; returnTo: string };

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
export async function finishOidc(env: Bindings, reqUrl: string, code: string, state: string, sealed: string): Promise<CallbackResult> {
  const row = await decryptJson<PendingAuth>(sealKey(env), sealed).catch(() => null);
  if (!row || row.state !== state || !(row.exp > Date.now())) throw new AuthError('認証の有効期限が切れたか、不正な要求です。最初からやり直してください');
  const cfg = providerConfig(env, row.provider);
  if (!cfg) throw new Error('このログイン方法は設定されていません');
  const tr = await fetch(cfg.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: baseUrl(env, reqUrl) + '/auth/callback', client_id: cfg.clientId, client_secret: cfg.clientSecret, code_verifier: row.verifier }) });
  if (!tr.ok) throw new Error('認証サーバーからトークンを取得できませんでした');
  const tok = (await tr.json()) as { id_token?: string };
  if (!tok.id_token) throw new Error('IDトークンがありません');
  let jwks = jwksCache.get(cfg.jwksUrl);
  if (!jwks) { jwks = createRemoteJWKSet(new URL(cfg.jwksUrl)); jwksCache.set(cfg.jwksUrl, jwks); }
  const { payload } = await jwtVerify(tok.id_token, jwks, { audience: cfg.clientId });
  if (!payload.iss || !cfg.issuerOk(payload.iss, payload)) throw new Error('発行者(iss)が不正です');
  if (payload.nonce !== row.nonce) throw new Error('nonceが一致しません');
  if (!payload.sub) throw new Error('subがありません');
  const email = typeof payload.email === 'string' ? payload.email : (typeof payload.preferred_username === 'string' && payload.preferred_username.includes('@') ? payload.preferred_username : null);
  let verified = false;
  if (row.provider === 'google') verified = payload.email_verified === true || payload.email_verified === 'true';
  // xms_edov は email クレームの検証結果。preferred_username で代用した値には適用しない
  else verified = payload.tid === MS_CONSUMER_TID || (typeof payload.email === 'string' && (payload.xms_edov === true || payload.xms_edov === '1'));
  return { purpose: row.purpose, userId: row.userId, inviteCode: row.inviteCode, adminTokenHash: row.adminTokenHash, returnTo: safeReturn(row.returnTo),
    claims: { iss: payload.iss, sub: payload.sub, email, emailVerified: verified, name: typeof payload.name === 'string' ? payload.name : null, provider: row.provider } };
}

// ---- 利用者解決 ----
export function newCardId(): string {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return 'U' + [...crypto.getRandomValues(new Uint8Array(11))].map((x) => a[x % a.length]).join('');
}
export class AuthError extends Error {}

async function createUser(db: D1Database, c: Claims, role: 'member' | 'admin', status: 'active' | 'pending'): Promise<string> {
  const uid = uuid();
  await db.batch([
    db.prepare('INSERT INTO users(id,display_name,email,role,status,card_id) VALUES(?,?,?,?,?,?)').bind(uid, c.name ?? c.email ?? '利用者', c.email, role, status, newCardId()),
    db.prepare('INSERT INTO identities(id,user_id,iss,sub,provider,email,email_verified,name) VALUES(?,?,?,?,?,?,?,?)').bind(uuid(), uid, c.iss, c.sub, c.provider, c.email, c.emailVerified ? 1 : 0, c.name),
  ]);
  return uid;
}

/** ログイン/新規登録。返り値は userId(statusがpendingの場合は AuthError) */
export async function resolveLogin(env: Bindings, r: CallbackResult): Promise<string> {
  const db = env.DB, c = r.claims;
  const ident = await db.prepare('SELECT i.user_id, u.status FROM identities i JOIN users u ON u.id=i.user_id WHERE i.iss=? AND i.sub=?').bind(c.iss, c.sub).first<{ user_id: string; status: string }>();
  if (ident) {
    if (ident.status === 'suspended') throw new AuthError('このアカウントは停止されています');
    if (ident.status === 'pending') throw new AuthError('登録は管理者の承認待ちです');
    if (r.purpose === 'admin_invite') await acceptAdminInviteFor(db, r, ident.user_id);
    return ident.user_id;
  }
  // 新規登録(メール一致による自動統合はしない)
  if (r.purpose === 'admin_invite') return acceptAdminInvite(db, r);
  if (env.BOOTSTRAP_ADMIN_EMAIL && c.emailVerified && c.email && c.email.toLowerCase() === env.BOOTSTRAP_ADMIN_EMAIL.toLowerCase()) {
    const has = await db.prepare("SELECT 1 FROM users WHERE role='admin' LIMIT 1").first();
    if (!has) { const id = await createUser(db, c, 'admin', 'active'); await audit(db, id, 'bootstrap_admin', id); return id; }
  }
  const mode = await getSetting(db, 'registration_mode', 'invite');
  let codeRow: { id: string } | null = null;
  if (r.inviteCode) codeRow = await db.prepare("SELECT id FROM member_invite_codes WHERE code=? AND status='active'").bind(r.inviteCode.trim()).first<{ id: string }>();
  if (mode === 'invite' && !codeRow) throw new AuthError('登録には有効な招待コードが必要です');
  if (r.inviteCode && !codeRow && mode !== 'open') throw new AuthError('招待コードが無効です');
  const status = mode === 'approval' ? 'pending' : 'active';
  const uid = await createUser(db, c, 'member', status);
  if (codeRow) await db.prepare('INSERT INTO member_invite_uses(code_id,user_id) VALUES(?,?)').bind(codeRow.id, uid).run();
  await audit(db, uid, 'register', uid, { mode, code: !!codeRow });
  if (status === 'pending') throw new AuthError('登録を受け付けました。管理者の承認をお待ちください');
  return uid;
}

/** 管理者招待の受諾。URL閲覧だけでは昇格せず、IdP認証+メール検証+一致を要求 */
async function acceptAdminInvite(db: D1Database, r: CallbackResult): Promise<string> {
  const uid = await acceptAdminInviteFor(db, r, null);
  return uid;
}
export async function acceptAdminInviteFor(db: D1Database, r: CallbackResult, existingUserId: string | null): Promise<string> {
  const c = r.claims;
  if (!r.adminTokenHash) throw new AuthError('招待トークンがありません');
  const inv = await db.prepare('SELECT id,email,status,expires_at FROM admin_invites WHERE token_hash=?').bind(r.adminTokenHash).first<{ id: string; email: string; status: string; expires_at: string }>();
  if (!inv || inv.status !== 'pending') throw new AuthError('この招待URLは使用済みか無効です');
  if (inv.expires_at <= ts()) { await db.prepare("UPDATE admin_invites SET status='expired' WHERE id=?").bind(inv.id).run(); throw new AuthError('この招待URLは有効期限が切れています'); }
  if (!c.emailVerified) throw new AuthError('外部アカウントのメールアドレスが検証済みではありません');
  if (!c.email || c.email.toLowerCase() !== inv.email.toLowerCase()) throw new AuthError('招待先メールアドレスと認証したアカウントのメールアドレスが一致しません');
  // 一度だけ使用(原子的に pending -> used)
  const used = await db.prepare("UPDATE admin_invites SET status='used', used_at=datetime('now') WHERE id=? AND status='pending' AND expires_at>datetime('now')").bind(inv.id).run();
  if (used.meta.changes !== 1) throw new AuthError('この招待URLは既に使用されています');
  let uid = existingUserId;
  if (uid) {
    await db.prepare("UPDATE users SET role='admin', status='active' WHERE id=?").bind(uid).run();
    const has = await db.prepare('SELECT 1 FROM identities WHERE iss=? AND sub=?').bind(c.iss, c.sub).first();
    if (!has) await db.prepare('INSERT INTO identities(id,user_id,iss,sub,provider,email,email_verified,name) VALUES(?,?,?,?,?,?,?,?)').bind(uuid(), uid, c.iss, c.sub, c.provider, c.email, 1, c.name).run();
  } else uid = await createUser(db, c, 'admin', 'active');
  await db.prepare('UPDATE admin_invites SET used_by=? WHERE id=?').bind(uid, inv.id).run();
  await audit(db, uid, 'admin_invite_accepted', inv.id, { email: inv.email });
  return uid;
}

export async function linkIdentity(db: D1Database, userId: string, c: Claims): Promise<void> {
  const ex = await db.prepare('SELECT user_id FROM identities WHERE iss=? AND sub=?').bind(c.iss, c.sub).first<{ user_id: string }>();
  if (ex) { if (ex.user_id === userId) return; throw new AuthError('この外部アカウントは既に別の利用者に連携されています'); }
  await db.prepare('INSERT INTO identities(id,user_id,iss,sub,provider,email,email_verified,name) VALUES(?,?,?,?,?,?,?,?)').bind(uuid(), userId, c.iss, c.sub, c.provider, c.email, c.emailVerified ? 1 : 0, c.name).run();
  await audit(db, userId, 'identity_link', c.provider);
}

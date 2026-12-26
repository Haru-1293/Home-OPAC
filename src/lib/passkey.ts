import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import type { AuthenticatorTransport, RegistrationResponseJSON, AuthenticationResponseJSON } from '@simplewebauthn/server';
import type { Bindings, SessionUser } from '../env';
import { addMs, audit } from './db';
import { b64url, fromB64url, randomToken, sha256Hex, encryptJson, decryptJson } from './crypto';
import { baseUrl, sealKey } from './auth';

const CHALLENGE_TTL_MS = 5 * 60_000;
export const MAX_PASSKEYS = 10;

/** RP ID / origin は公開URL(PUBLIC_BASE_URL)または受信URLから決定。ドメインを変えると既存パスキーは使えなくなる */
export function rp(env: Bindings, reqUrl: string) {
  const origin = baseUrl(env, reqUrl); return { rpID: new URL(origin).hostname, origin, rpName: env.APP_NAME || '私の図書室' };
}
async function putChallenge(db: D1Database, challenge: string, purpose: 'register', userId: string | null): Promise<string> {
  const id = randomToken(24);
  await db.prepare("DELETE FROM webauthn_challenges WHERE expires_at<datetime('now')").run();
  await db.prepare('INSERT INTO webauthn_challenges(id_hash,challenge,purpose,user_id,expires_at) VALUES(?,?,?,?,?)').bind(await sha256Hex(id), challenge, purpose, userId, addMs(CHALLENGE_TTL_MS)).run();
  return id;
}
/** チャレンジは1回限り(取得と同時に削除) */
async function takeChallenge(db: D1Database, id: string, purpose: string): Promise<{ challenge: string; user_id: string | null } | null> {
  return db.prepare("DELETE FROM webauthn_challenges WHERE id_hash=? AND purpose=? AND expires_at>datetime('now') RETURNING challenge,user_id").bind(await sha256Hex(String(id)), purpose).first();
}

export async function registrationOptions(env: Bindings, reqUrl: string, user: SessionUser) {
  const { rpID, rpName } = rp(env, reqUrl);
  const have = (await env.DB.prepare('SELECT id,transports FROM passkeys WHERE user_id=?').bind(user.id).all<{ id: string; transports: string | null }>()).results;
  if (have.length >= MAX_PASSKEYS) throw new Error(`パスキーは${MAX_PASSKEYS}個まで登録できます`);
  const options = await generateRegistrationOptions({
    rpName, rpID, userName: user.email || user.displayName || user.id, userDisplayName: user.displayName || undefined,
    userID: new TextEncoder().encode(user.id), attestationType: 'none',
    excludeCredentials: have.map((h) => ({ id: h.id, transports: h.transports ? JSON.parse(h.transports) as AuthenticatorTransport[] : undefined })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, // 端末内のユーザー確認(生体/PIN)を必須にし、ユーザー名なしログインに対応
  });
  return { options, challengeId: await putChallenge(env.DB, options.challenge, 'register', user.id) };
}
export async function verifyRegistration(env: Bindings, reqUrl: string, user: SessionUser, challengeId: string, response: RegistrationResponseJSON, name: string) {
  const ch = await takeChallenge(env.DB, challengeId, 'register');
  if (!ch || ch.user_id !== user.id) throw new Error('登録の有効期限が切れました。もう一度お試しください');
  const { rpID, origin } = rp(env, reqUrl);
  const v = await verifyRegistrationResponse({ response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
  if (!v.verified || !v.registrationInfo) throw new Error('パスキーを検証できませんでした');
  const c = v.registrationInfo.credential;
  try {
    await env.DB.prepare('INSERT INTO passkeys(id,user_id,public_key,counter,transports,device_type,backed_up,name,rp_id) VALUES(?,?,?,?,?,?,?,?,?)')
      .bind(c.id, user.id, b64url(c.publicKey), c.counter, JSON.stringify(c.transports ?? response.response.transports ?? []), v.registrationInfo.credentialDeviceType, v.registrationInfo.credentialBackedUp ? 1 : 0, (name || 'パスキー').slice(0, 40), rpID).run();
  } catch { throw new Error('このパスキーは既に登録されています'); }
  await audit(env.DB, user, 'passkey_add', c.id.slice(0, 12));
}

export async function loginOptions(env: Bindings, reqUrl: string) {
  const { rpID } = rp(env, reqUrl);
  // allowCredentials を指定しない = 端末に保存されたパスキーから選ぶ(ユーザー名入力なし)
  const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
  // DBには書かない(未ログインで何度でも呼べるため)。challengeId は暗号化したチャレンジそのもの
  const pending = { t: 'pk', challenge: options.challenge, exp: Date.now() + CHALLENGE_TTL_MS };
  return { options, challengeId: await encryptJson(sealKey(env), pending) };
}
export async function verifyLogin(env: Bindings, reqUrl: string, challengeId: string, response: AuthenticationResponseJSON): Promise<string> {
  const ch = await decryptJson<{ t: string; challenge: string; exp: number }>(sealKey(env), String(challengeId)).catch(() => null);
  if (!ch || ch.t !== 'pk' || !(ch.exp > Date.now())) throw new Error('認証の有効期限が切れました。もう一度お試しください');
  const pk = await env.DB.prepare('SELECT p.*, u.status FROM passkeys p JOIN users u ON u.id=p.user_id WHERE p.id=?').bind(response.id).first<{ id: string; user_id: string; public_key: string; counter: number; transports: string | null; status: string }>();
  if (!pk) throw new Error('このパスキーは登録されていません');
  const { rpID, origin } = rp(env, reqUrl);
  const v = await verifyAuthenticationResponse({ response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
    credential: { id: pk.id, publicKey: fromB64url(pk.public_key) as Uint8Array<ArrayBuffer>, counter: pk.counter, transports: pk.transports ? JSON.parse(pk.transports) : undefined } });
  if (!v.verified) throw new Error('パスキーを検証できませんでした');
  if (pk.status === 'suspended') throw new Error('このアカウントは停止されています');
  if (pk.status !== 'active') throw new Error('登録は管理者の承認待ちです');
  // チャレンジは1回限り。署名の検証に通った要求だけを記録する
  await env.DB.prepare("DELETE FROM webauthn_challenges WHERE expires_at<datetime('now')").run();
  try { await env.DB.prepare("INSERT INTO webauthn_challenges(id_hash,challenge,purpose,user_id,expires_at) VALUES(?,?,'login',?,?)").bind(await sha256Hex('used:' + ch.challenge), ch.challenge, pk.user_id, addMs(CHALLENGE_TTL_MS)).run(); }
  catch { throw new Error('この認証は使用済みです。もう一度お試しください'); }
  // カウンタは単調増加を確認(同期パスキーは0のままのことがある)
  const nc = v.authenticationInfo.newCounter;
  if (nc !== 0 || pk.counter !== 0) { const r = await env.DB.prepare('UPDATE passkeys SET counter=?, last_used_at=datetime(\'now\') WHERE id=? AND counter<?').bind(nc, pk.id, nc).run(); if (r.meta.changes !== 1) throw new Error('パスキーのカウンタが不正です(複製の可能性)'); }
  else await env.DB.prepare("UPDATE passkeys SET last_used_at=datetime('now') WHERE id=?").bind(pk.id).run();
  return pk.user_id;
}
/** ログイン手段の残数(連携アカウント + パスキー) */
export async function loginMethodCount(db: D1Database, userId: string): Promise<number> {
  const r = await db.prepare('SELECT (SELECT COUNT(*) FROM identities WHERE user_id=?) + (SELECT COUNT(*) FROM passkeys WHERE user_id=?) n').bind(userId, userId).first<{ n: number }>();
  return r?.n ?? 0;
}

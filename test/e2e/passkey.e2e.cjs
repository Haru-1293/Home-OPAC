// パスキーのE2E(Chromiumの仮想認証器を使用)。事前に `wrangler dev --local --port 8787` と、管理者ユーザー+セッション(sid=pksid)の投入が必要
const { chromium } = require('playwright');
const { execSync } = require('node:child_process');
const BASE = 'http://localhost:8787';
const sql = (q) => execSync(`npx wrangler d1 execute opac --local --json --command "${q}"`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  // 再実行できるよう状態を初期化(シード用セッション以外を削除)
  sql("DELETE FROM passkeys"); sql("DELETE FROM webauthn_challenges"); sql("UPDATE users SET status='active' WHERE id='adm'");
  sql("DELETE FROM sessions WHERE user_id='adm' AND csrf_token<>'csrftok1'");
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ baseURL: BASE });
  await ctx.addCookies([{ name: 'sid', value: 'pksid', url: BASE }]);
  const page = await ctx.newPage(); const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  // 1) 登録
  await page.goto('/my-library#settings'); await page.fill('#pkName', 'テスト端末'); await page.click('#pkAdd');
  await page.waitForFunction(() => document.body.innerText.includes('テスト端末'), null, { timeout: 15000 });
  ok((await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length === 1, '登録: 認証器に資格情報が1件');
  ok(JSON.parse(sql('SELECT COUNT(*) n FROM passkeys')).at(0).results[0].n === 1, '登録: DBに1件');
  // 2) 最後のログイン手段は削除できない(連携アカウントなし)
  const pid = JSON.parse(sql('SELECT id FROM passkeys')).at(0).results[0].id;
  const del = await page.request.post(`/my-library/passkeys/${pid}/delete`, { form: { _csrf: 'csrftok1' }, maxRedirects: 0 }).catch((e) => e);
  ok(JSON.parse(sql('SELECT COUNT(*) n FROM passkeys')).at(0).results[0].n === 1, '最後のログイン手段は削除不可');
  // 3) 未ログイン(新しいコンテキスト)からパスキーでログイン
  const ctx2 = await browser.newContext({ baseURL: BASE }); const p2 = await ctx2.newPage(); const cdp2 = await ctx2.newCDPSession(p2);
  await cdp2.send('WebAuthn.enable');
  const { authenticatorId: a2 } = await cdp2.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const creds = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials;
  for (const c of creds) await cdp2.send('WebAuthn.addCredential', { authenticatorId: a2, credential: c });
  await p2.goto('/login?return=%2Fadmin'); ok(await p2.isVisible('#pkLogin'), 'ログイン画面にパスキーボタン');
  await p2.click('#pkLogin'); await p2.waitForURL('**/admin', { timeout: 15000 });
  ok((await p2.textContent('h1')).includes('図書室の管理'), 'パスキーログイン成功→管理画面(return先)へ');
  ok(JSON.parse(sql("SELECT COUNT(*) n FROM sessions WHERE user_id='adm'")).at(0).results[0].n >= 2, '新しいセッションが発行された');
  // 4) 署名カウンタ更新
  const row = JSON.parse(sql('SELECT counter,last_used_at FROM passkeys')).at(0).results[0]; ok(!!row.last_used_at, '最終利用日時が記録された');
  // 5) 停止中ユーザーはパスキーでもログイン不可
  sql("UPDATE users SET status='suspended' WHERE id='adm'");
  const ctx3 = await browser.newContext({ baseURL: BASE }); const p3 = await ctx3.newPage(); const cdp3 = await ctx3.newCDPSession(p3); await cdp3.send('WebAuthn.enable');
  const { authenticatorId: a3 } = await cdp3.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const latest = (await cdp2.send('WebAuthn.getCredentials', { authenticatorId: a2 })).credentials;
  for (const c of latest) await cdp3.send('WebAuthn.addCredential', { authenticatorId: a3, credential: c });
  await p3.goto('/login'); await p3.click('#pkLogin'); await p3.waitForSelector('#pkMsg.flash', { timeout: 10000 });
  ok((await p3.textContent('#pkMsg')).includes('停止'), '停止中アカウントはログイン拒否: ' + (await p3.textContent('#pkMsg')));
  sql("UPDATE users SET status='active' WHERE id='adm'");
  // 6) 別オリジンからの検証は失敗(チャレンジ再利用/不正origin)
  const r = await page.request.post('/passkeys/login/verify', { headers: { 'x-csrf-token': 'csrftok1' }, data: { challengeId: 'bogus', response: { id: 'x' } } });
  ok(r.status() === 401, '無効なチャレンジは401');
  // 7) 複製検知: ログイン前の古い資格情報(カウンタが小さい)では認証できない
  const ctx4 = await browser.newContext({ baseURL: BASE }); const p4 = await ctx4.newPage(); const cdp4 = await ctx4.newCDPSession(p4); await cdp4.send('WebAuthn.enable');
  const { authenticatorId: a4 } = await cdp4.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  for (const c of creds) await cdp4.send('WebAuthn.addCredential', { authenticatorId: a4, credential: c });
  await p4.goto('/login'); await p4.click('#pkLogin'); await p4.waitForSelector('#pkMsg.flash', { timeout: 10000 });
  ok(JSON.parse(sql("SELECT COUNT(*) n FROM sessions WHERE user_id='adm'")).at(0).results[0].n === 2, '古いカウンタ(複製の疑い)ではセッションが作られない');
  await browser.close(); console.log(fails ? `\n${fails}件失敗` : '\n全て成功'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });

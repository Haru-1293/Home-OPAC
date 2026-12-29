import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { Page, Csrf, fmtDate } from '../views/layout';
import { AL, go } from './admin';
import { requireAdmin } from '../middleware';
import { audit, getSetting, setSetting, addMs, ts, jstDate } from '../lib/db';
import { formatControl, parseControl } from '../lib/control';
import { logoUrl, hasCustomLogo, saveLogo, isSquarePng, LOGO_MAX_BYTES } from '../lib/logo';
import { COVER_UNITS, coverSeconds, getCoverCache, setCoverCache } from '../lib/coverCache';
import { loanItem, returnItem, renewItem, findItemByControl } from '../lib/circulation';
import { generateCode, randomToken, sha256Hex, uuid, b64url, sha256B64url } from '../lib/crypto';
import { ADMIN_INVITE_TTL_MS, baseUrl, newCardId } from '../lib/auth';
import { qrSvg } from '../lib/qr';
import { sealSecret, sendLogged, retryMail, renderTemplate, type Attachment } from '../lib/mail';
import { hasMailAccount, queueMails, flushMailQueue, groupMails, sendNow } from '../lib/mailQueue';
import { noticeStmt } from '../lib/notices';

export const admin2 = new Hono<AppEnv>();
admin2.use('/admin/*', requireAdmin);

// ================= 貸出・返却・延長 =================
admin2.get('/admin/circulation', (c) => AL(c, '貸出・返却・延長', (
  <Page><h1 class="pt">貸出・返却・延長</h1><p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a></p>
    <div class="modebar" id="modes" role="group" aria-label="モード"><button type="button" data-mode="loan" aria-pressed="true">貸出</button><button type="button" data-mode="return" aria-pressed="false">返却</button><button type="button" data-mode="renew" aria-pressed="false">延長</button></div>
    <div class="scan sans">
      <div><div class="box"><label class="f">HIDリーダー入力(Code 128 + Enter)<input id="codeIn" type="text" autocomplete="off" autofocus placeholder="読み取り待機中" /></label>
        <div class="hrow" style="margin-top:10px"><button type="button" class="secondary" id="camBtn">カメラで読み取る</button></div>
        <div id="camWrap" hidden style="margin-top:12px"><div class="cam"><video id="camVideo" playsinline muted></video><div class="frame"></div></div><p class="muted" style="font-size:12px">QRのみ。中央の枠に収めてください。</p></div>
        <p class="muted" style="font-size:12px;margin-bottom:0">操作コード(Code 128): CMD-LOAN / CMD-RETURN / CMD-RENEW / CMD-CONFIRM / CMD-CANCEL</p></div></div>
      <div><div class="box" id="cardBox"><strong>貸出先</strong>: <span id="cardName" class="muted">利用者の貸出カードを読み取ってください</span> <button type="button" class="secondary small" id="cardClear" hidden>解除</button></div>
        <div class="tablewrap"><table class="t scanlist"><thead><tr><th>管理番号</th><th>書名</th><th>状態</th><th>操作</th><th></th></tr></thead><tbody id="list"><tr><td colspan={5} class="muted">読み取った資料がここに並びます</td></tr></tbody></table></div>
        <div class="hrow" style="margin-top:12px"><button type="button" class="primary" id="confirmBtn" disabled>確定する</button><button type="button" class="secondary" id="cancelBtn">未確定を破棄</button></div>
        <div id="result" role="status" style="margin-top:12px"></div></div></div></Page>), ['/scanner.js', '/circulation.js']));

admin2.get('/admin/api/card', async (c) => {
  const id = (c.req.query('id') || '').trim();
  const u = await c.env.DB.prepare("SELECT id,display_name,status FROM users WHERE card_id=?").bind(id).first<{ id: string; display_name: string; status: string }>();
  if (!u) return c.json({ ok: false, error: '貸出カードが登録されていません' }, 404);
  const n = await c.env.DB.prepare('SELECT COUNT(*) n FROM loans WHERE user_id=? AND returned_at IS NULL').bind(u.id).first<{ n: number }>();
  return c.json({ ok: true, user: { name: u.display_name, status: u.status, loans: n?.n ?? 0 } });
});
admin2.post('/admin/api/circulation/commit', async (c) => {
  const b = await c.req.json<{ mode: string; card?: string; items: string[] }>().catch(() => null);
  if (!b || !Array.isArray(b.items) || b.items.length === 0 || b.items.length > 100) return c.json({ ok: false, error: '対象が不正です' }, 400);
  const me = c.get('user')!, db = c.env.DB, results: any[] = [];
  let userId: string | null = null;
  if (b.mode === 'loan') {
    const u = await db.prepare("SELECT id,status FROM users WHERE card_id=?").bind(String(b.card ?? '')).first<{ id: string; status: string }>();
    if (!u || u.status !== 'active') return c.json({ ok: false, error: '貸出カードが無効です' }, 400); userId = u.id;
  } else if (b.mode !== 'return' && b.mode !== 'renew') return c.json({ ok: false, error: 'モードが不正です' }, 400);
  const seen = new Set<number>();
  for (const code of b.items) {
    const n = parseControl(String(code)); if (!n) { results.push({ code, ok: false, error: '管理番号の形式が不正です' }); continue; }
    if (seen.has(n)) { results.push({ code: formatControl(n), ok: false, error: '重複しています' }); continue; } seen.add(n);
    // サーバー側で再検証しながら1件ずつ処理(一部失敗でも他は継続し、結果を返す)
    const r = b.mode === 'loan' ? await loanItem(db, n, userId!, me) : b.mode === 'return' ? await returnItem(db, n, me) : await renewItem(db, n, me);
    results.push({ code: formatControl(n), ...(r.ok ? { ok: true, title: r.title, due: (r as any).due ?? null, readyFor: (r as any).readyFor?.length ?? 0 } : { ok: false, error: r.error }) });
  }
  return c.json({ ok: true, results });
});

// 書籍の詳細ページから、管理者が自分で借りる・返す
admin2.post('/admin/items/:n/borrow', async (c) => {
  const n = Number(c.req.param('n')), u = c.get('user')!;
  const it = await findItemByControl(c.env.DB, n);
  const back = it?.manifestation_id ? '/books/' + it.manifestation_id : '/catalog';
  const r = await loanItem(c.env.DB, n, u.id, u);
  return r.ok ? go(c, back, `${formatControl(n)} を借りました(返却期限 ${r.due})`) : go(c, back, undefined, r.error);
});
admin2.post('/admin/items/:n/return', async (c) => {
  const n = Number(c.req.param('n')), u = c.get('user')!;
  const it = await findItemByControl(c.env.DB, n);
  const back = it?.manifestation_id ? '/books/' + it.manifestation_id : '/catalog';
  if (it && it.status === 'on_loan' && it.loan_user_id !== u.id) return go(c, back, undefined, 'この資料は他の利用者が借りています');
  const r = await returnItem(c.env.DB, n, u);
  if (!r.ok) return go(c, back, undefined, r.error);
  return go(c, back, `${formatControl(n)} を返却しました`);
});
// ================= 貸出中の一覧 =================
admin2.get('/admin/loans', async (c) => {
  const db = c.env.DB, csrf = c.get('csrf'), today = jstDate(), onlyOver = c.req.query('f') === 'overdue';
  const all = (await db.prepare(`SELECT i.control_number n,m.title,m.id mid,u.display_name,l.loaned_at,l.due_date,l.renewals FROM loans l
    JOIN items i ON i.id=l.item_id JOIN users u ON u.id=l.user_id LEFT JOIN manifestations m ON m.id=i.manifestation_id
    WHERE l.returned_at IS NULL ORDER BY l.due_date, i.control_number`).all<any>()).results;
  const resv = (await db.prepare(`SELECT r.status,r.created_at,m.title,m.id mid,u.display_name FROM reservations r JOIN users u ON u.id=r.user_id JOIN manifestations m ON m.id=r.manifestation_id
    WHERE r.status IN ('waiting','ready') ORDER BY (r.status='ready') DESC, r.created_at`).all<any>()).results;
  const over = all.filter((l) => l.due_date < today), rows = onlyOver ? over : all;
  const days = (due: string) => Math.round((Date.parse(today) - Date.parse(due)) / 86400_000);
  return AL(c, '貸出中の一覧', (
    <Page><h1 class="pt">貸出中の一覧</h1><p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a></p>
      <nav class="sortbar" aria-label="絞り込み"><a href="/admin/loans" aria-current={!onlyOver ? 'true' : undefined}>すべて {all.length}冊</a><a href="/admin/loans?f=overdue" aria-current={onlyOver ? 'true' : undefined}>期限超過 {over.length}冊</a></nav>
      <div class="tablewrap"><table class="t loans"><thead><tr><th>返却期限</th><th>利用者</th><th>書名</th><th>管理番号</th><th>貸出日</th><th></th></tr></thead><tbody>
        {rows.length === 0 && <tr><td colspan={6} class="muted">{onlyOver ? '期限を過ぎた本はありません。' : '貸出中の本はありません。'}</td></tr>}
        {rows.map((l) => <tr><td style="white-space:nowrap">{l.due_date}{l.due_date < today ? <> <span class="badge bad">{days(l.due_date)}日超過</span></> : l.due_date === today ? <> <span class="badge loan">今日まで</span></> : null}</td>
          <td>{l.display_name}</td><td>{l.mid ? <a href={`/books/${l.mid}`}>{l.title}</a> : '(書誌未登録)'}</td>
          <td><a href={`/admin/items/${formatControl(l.n)}`}>{formatControl(l.n)}</a></td><td style="white-space:nowrap">{fmtDate(l.loaned_at)}{l.renewals ? <span class="muted">(延長{l.renewals}回)</span> : null}</td>
          <td><form method="post" action={`/admin/loans/${l.n}/return`} data-confirm={`${l.display_name}さんの「${l.title ?? formatControl(l.n)}」を返却にします。よろしいですか?`}><Csrf token={csrf} /><button class="secondary small" type="submit">返却にする</button></form></td></tr>)}</tbody></table></div>
      <h2 class="section-title">予約</h2>
      <div class="tablewrap"><table class="t"><thead><tr><th>状態</th><th>利用者</th><th>書名</th><th>予約日</th></tr></thead><tbody>
        {resv.length === 0 && <tr><td colspan={4} class="muted">予約はありません。</td></tr>}
        {resv.map((r) => <tr><td>{r.status === 'ready' ? <span class="badge">受取可能</span> : <span class="badge gray">順番待ち</span>}</td><td>{r.display_name}</td><td><a href={`/books/${r.mid}`}>{r.title}</a></td><td>{fmtDate(r.created_at)}</td></tr>)}</tbody></table></div>
    </Page>), ['/app.js']);
});
admin2.post('/admin/loans/:n/return', async (c) => {
  const n = Number(c.req.param('n')), r = await returnItem(c.env.DB, n, c.get('user')!);
  if (!r.ok) return go(c, '/admin/loans', undefined, r.error);
  return go(c, '/admin/loans', `${formatControl(n)} を返却にしました`);
});

// ================= 招待 =================
async function invitesPage(c: Context<AppEnv>, fallback?: { url: string; error: string }) {
  const csrf = c.get('csrf'), db = c.env.DB, base = baseUrl(c.env, c.req.url);
  const mode = await getSetting(db, 'registration_mode', 'invite');
  const codes = (await db.prepare('SELECT c.*, (SELECT COUNT(*) FROM member_invite_uses u WHERE u.code_id=c.id) uses FROM member_invite_codes c ORDER BY c.created_at DESC').all<any>()).results;
  const admins = (await db.prepare('SELECT id,email,status,created_at,expires_at FROM admin_invites ORDER BY created_at DESC LIMIT 20').all<any>()).results;
  // URLの値はそのまま表示せず、実在するコードのときだけ出す
  const shown = codes.find((k) => k.code === c.req.query('code'))?.code;
  const sl: Record<string, string> = { active: '有効', paused: '停止中', revoked: '無効' };
  return AL(c, '招待', (
    <Page><h1 class="pt">招待</h1><p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a></p>
      <div class="box sans"><h2>登録方式</h2><form method="post" action="/admin/invites/mode" class="hrow"><Csrf token={csrf} />
        <select name="mode" style="max-width:320px">{[['invite', '招待制(招待コードが必要)'], ['approval', '管理者承認制'], ['open', '公開登録']].map(([v, l]) => <option value={v} selected={mode === v}>{l}</option>)}</select><button class="primary" type="submit">変更</button></form></div>
      <h2 class="section-title">一般利用者向け招待コード</h2>
      <div class="box sans"><form method="post" action="/admin/invites/code" class="hrow"><Csrf token={csrf} /><label class="f">コード(空欄で自動生成)<input type="text" name="code" maxlength={40} pattern="[A-Za-z0-9_\-]*" /></label><label class="f">ラベル<input type="text" name="label" maxlength={60} /></label><button class="primary" type="submit" style="align-self:end">発行</button></form>
        <p class="muted" style="font-size:12px">有効期限なし・使用回数無制限。停止・再開・無効化できます。招待コードだけでは管理者権限は付与されません。</p></div>
      <div class="tablewrap"><table class="t"><thead><tr><th>コード</th><th>ラベル</th><th>状態</th><th>利用数</th><th>招待URL / QR</th><th>操作</th></tr></thead><tbody>
        {codes.map((k) => <tr><td><strong>{k.code}</strong></td><td>{k.label}</td><td><span class={`badge ${k.status === 'active' ? '' : 'gray'}`}>{sl[k.status]}</span></td><td>{k.uses}</td>
          <td>{k.status === 'active' && <details><summary>{`${base}/login?invite=${k.code}`}</summary><div style="width:140px" dangerouslySetInnerHTML={{ __html: qrSvg(`${base}/login?invite=${k.code}`) }} /></details>}</td>
          <td class="hrow">{k.status === 'active' ? <form method="post" action={`/admin/invites/code/${k.id}/paused`}><Csrf token={csrf} /><button class="secondary small" type="submit">停止</button></form> : k.status === 'paused' ? <form method="post" action={`/admin/invites/code/${k.id}/active`}><Csrf token={csrf} /><button class="secondary small" type="submit">再開</button></form> : null}
            {k.status !== 'revoked' && <form method="post" action={`/admin/invites/code/${k.id}/revoked`}><Csrf token={csrf} /><button class="danger small" type="submit">無効化</button></form>}</td></tr>)}</tbody></table></div>
      {shown && <p class="flash ok">発行したコード: <strong>{shown}</strong></p>}
      <h2 class="section-title">管理者を招待</h2>
      <div class="box sans"><form method="post" action="/admin/invites/admin" class="stack"><Csrf token={csrf} /><label class="f">招待先メールアドレス<input type="email" name="email" required placeholder="name@example.com" /></label>
        <p class="muted" style="font-size:12px;margin:0">一時URLを招待メールで送ります。URLは1回限り・有効期限24時間(暫定)。本人がGoogle/Microsoftで認証し、メールアドレスの検証と一致を確認してから権限を付与します。メール送信アカウントが未設定の場合は、URLを画面に1度だけ表示します。</p>
        <div><button class="primary" type="submit">招待メールを送信</button></div></form></div>
      {fallback && <div class="flash ok" style="word-break:break-all">メールを送信できなかった({fallback.error})ため、招待URLを直接お渡しください(この画面を閉じると再表示できません): <br /><strong>{fallback.url}</strong></div>}
      <div class="tablewrap"><table class="t"><thead><tr><th>招待先</th><th>状態</th><th>作成</th><th>期限</th><th>操作</th></tr></thead><tbody>
        {admins.map((a) => { const exp = a.status === 'pending' && a.expires_at <= ts(); const st = exp ? 'expired' : a.status; return <tr><td>{a.email}</td><td>{({ pending: '送信済み(未使用)', used: '使用済み', revoked: '取り消し', expired: '期限切れ' } as any)[st]}</td><td>{fmtDate(a.created_at)}</td><td>{a.expires_at}</td>
          <td class="hrow">{(st === 'pending' || st === 'expired') && <form method="post" action={`/admin/invites/admin/${a.id}/resend`}><Csrf token={csrf} /><button class="secondary small" type="submit">再送(新しいURL)</button></form>}
            {st === 'pending' && <form method="post" action={`/admin/invites/admin/${a.id}/revoke`}><Csrf token={csrf} /><button class="danger small" type="submit">取り消し</button></form>}</td></tr>; })}</tbody></table></div>
    </Page>), ['/app.js']);
}
admin2.get('/admin/invites', (c) => invitesPage(c));
admin2.post('/admin/invites/mode', async (c) => { const f = await c.req.parseBody(); const m = String(f.mode); if (!['invite', 'approval', 'open'].includes(m)) return go(c, '/admin/invites', undefined, '不正な値です'); await setSetting(c.env.DB, 'registration_mode', m); await audit(c.env.DB, c.get('user'), 'registration_mode', m); return go(c, '/admin/invites', '登録方式を変更しました'); });
admin2.post('/admin/invites/code', async (c) => {
  const f = await c.req.parseBody(); let code = String(f.code ?? '').trim() || generateCode(10);
  if (!/^[A-Za-z0-9_\-]{4,40}$/.test(code)) return go(c, '/admin/invites', undefined, 'コードは半角英数字・ハイフン・アンダースコアの4〜40文字にしてください');
  try { await c.env.DB.prepare('INSERT INTO member_invite_codes(id,code,label,created_by) VALUES(?,?,?,?)').bind(uuid(), code, String(f.label ?? '').slice(0, 60), c.get('user')!.id).run(); } catch { return go(c, '/admin/invites', undefined, 'このコードは既に使われています'); }
  await audit(c.env.DB, c.get('user'), 'invite_code_create', code); return go(c, '/admin/invites?code=' + encodeURIComponent(code));
});
admin2.post('/admin/invites/code/:id/:st', async (c) => { const st = c.req.param('st'); if (!['active', 'paused', 'revoked'].includes(st)) return c.text('bad', 400); await c.env.DB.prepare("UPDATE member_invite_codes SET status=? WHERE id=? AND status<>'revoked'").bind(st, c.req.param('id')).run(); await audit(c.env.DB, c.get('user'), 'invite_code_' + st, c.req.param('id')); return go(c, '/admin/invites', '更新しました'); });

async function issueAdminInvite(c: any, email: string, replaceId?: string) {
  const token = randomToken(32), id = uuid();
  if (replaceId) await c.env.DB.prepare("UPDATE admin_invites SET status='revoked' WHERE id=? AND status='pending'").bind(replaceId).run();
  await c.env.DB.prepare('INSERT INTO admin_invites(id,token_hash,email,created_by,expires_at) VALUES(?,?,?,?,?)').bind(id, await sha256Hex(token), email, c.get('user').id, addMs(ADMIN_INVITE_TTL_MS)).run();
  const url = `${baseUrl(c.env, c.req.url)}/invite/admin?token=${token}`;
  const r = await sendLogged(c.env, null, { to: [email], subject: `【${c.env.APP_NAME}】管理者への招待`, text: `${c.env.APP_NAME}の管理者に招待されました。\n\n以下のURLを開き、このメールアドレスに紐づくGoogleまたはMicrosoftアカウントで認証してください。\nURLは1回限り有効で、24時間で失効します。\n\n${url}\n\n心当たりがない場合は、このメールを破棄してください。\n` }, 'admin_invite');
  await audit(c.env.DB, c.get('user'), 'admin_invite_create', id, { email, mailed: r.ok });
  // 失敗時のURLはリダイレクトに載せず(履歴やログに残るため)、この応答で一度だけ表示する
  return r.ok ? go(c, '/admin/invites', `${email} に招待メールを送信しました`) : invitesPage(c, { url, error: r.error ?? '' });
}
admin2.post('/admin/invites/admin', async (c) => { const f = await c.req.parseBody(); const email = String(f.email ?? '').trim(); if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) return go(c, '/admin/invites', undefined, 'メールアドレスが不正です'); return issueAdminInvite(c, email); });
admin2.post('/admin/invites/admin/:id/resend', async (c) => { const r = await c.env.DB.prepare("SELECT email FROM admin_invites WHERE id=? AND status IN ('pending','expired')").bind(c.req.param('id')).first<{ email: string }>(); if (!r) return go(c, '/admin/invites', undefined, '再送できません'); return issueAdminInvite(c, r.email, c.req.param('id')); });
admin2.post('/admin/invites/admin/:id/revoke', async (c) => { await c.env.DB.prepare("UPDATE admin_invites SET status='revoked' WHERE id=? AND status='pending'").bind(c.req.param('id')).run(); await audit(c.env.DB, c.get('user'), 'admin_invite_revoke', c.req.param('id')); return go(c, '/admin/invites', '取り消しました'); });

// ================= 利用者管理 =================
admin2.get('/admin/users', async (c) => {
  const csrf = c.get('csrf'), me = c.get('user')!;
  const rows = (await c.env.DB.prepare(`SELECT u.id,u.display_name,u.email,u.role,u.status,u.created_at,(SELECT COUNT(*) FROM loans l WHERE l.user_id=u.id AND l.returned_at IS NULL) loans,(SELECT GROUP_CONCAT(provider) FROM identities i WHERE i.user_id=u.id) provs FROM users u ORDER BY (u.status='pending') DESC, u.created_at`).all<any>()).results;
  const sl: Record<string, string> = { active: '有効', pending: '承認待ち', suspended: '停止中' };
  return AL(c, '利用者管理', (
    <Page><h1 class="pt">利用者管理</h1><p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a></p>
      <div class="tablewrap"><table class="t"><thead><tr><th>名前</th><th>メール</th><th>権限</th><th>状態</th><th>連携</th><th>貸出中</th><th>操作</th></tr></thead><tbody>
        {rows.map((u) => <tr><td>{u.display_name}{u.id === me.id && <span class="badge">自分</span>}</td><td>{u.email ?? ''}</td><td>{u.role === 'admin' ? <span class="badge loan">管理者</span> : '一般'}</td><td><span class={`badge ${u.status === 'active' ? '' : 'bad'}`}>{sl[u.status]}</span></td><td>{u.provs}</td><td>{u.loans}</td>
          <td class="hrow">{u.status === 'pending' && <form method="post" action={`/admin/users/${u.id}/status/active`}><Csrf token={csrf} /><button class="primary small" type="submit">承認</button></form>}
            {u.id !== me.id && u.status === 'active' && <form method="post" action={`/admin/users/${u.id}/status/suspended`} data-confirm="この利用者を停止します(セッションも終了します)。よろしいですか?"><Csrf token={csrf} /><button class="danger small" type="submit">停止</button></form>}
            {u.id !== me.id && u.status === 'suspended' && <form method="post" action={`/admin/users/${u.id}/status/active`}><Csrf token={csrf} /><button class="secondary small" type="submit">再開</button></form>}
            {u.id !== me.id && u.role === 'admin' && <form method="post" action={`/admin/users/${u.id}/demote`} data-confirm="管理者権限を外します。よろしいですか?"><Csrf token={csrf} /><button class="secondary small" type="submit">管理者を解除</button></form>}
            {u.status === 'active' && <a class="secondary small" href={`/admin/mail?u=${u.id}#send`}>メール</a>}
            <form method="post" action={`/admin/users/${u.id}/reissue-card`} data-confirm="貸出カードを再発行します。古いカードは使えなくなります。"><Csrf token={csrf} /><button class="secondary small" type="submit">カード再発行</button></form></td></tr>)}</tbody></table></div>
      <p class="notice">管理者権限の付与は「招待」ページの管理者招待からのみ行えます(利用者の招待コードでは付与されません)。</p></Page>), ['/app.js']);
});
admin2.post('/admin/users/:id/status/:st', async (c) => {
  const id = c.req.param('id'), st = c.req.param('st'), me = c.get('user')!; if (!['active', 'suspended'].includes(st) || id === me.id) return go(c, '/admin/users', undefined, 'この操作はできません');
  await c.env.DB.batch([c.env.DB.prepare('UPDATE users SET status=? WHERE id=?').bind(st, id), ...(st === 'suspended' ? [c.env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(id)] : [])]);
  await audit(c.env.DB, me, 'user_status', id, { st }); return go(c, '/admin/users', '更新しました');
});
admin2.post('/admin/users/:id/demote', async (c) => {
  const id = c.req.param('id'), me = c.get('user')!; if (id === me.id) return go(c, '/admin/users', undefined, '自分自身は解除できません');
  const n = await c.env.DB.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND status='active'").first<{ n: number }>(); if ((n?.n ?? 0) <= 1) return go(c, '/admin/users', undefined, '最後の管理者は解除できません');
  await c.env.DB.prepare("UPDATE users SET role='member' WHERE id=?").bind(id).run(); await audit(c.env.DB, me, 'admin_demote', id); return go(c, '/admin/users', '管理者権限を解除しました');
});
admin2.post('/admin/users/:id/reissue-card', async (c) => { await c.env.DB.prepare('UPDATE users SET card_id=? WHERE id=?').bind(newCardId(), c.req.param('id')).run(); await audit(c.env.DB, c.get('user'), 'card_reissue', c.req.param('id')); return go(c, '/admin/users', '貸出カードを再発行しました'); });

// ================= 設定 =================
admin2.get('/admin/settings', async (c) => {
  const db = c.env.DB, csrf = c.get('csrf'); const g = (k: string, d: string) => getSetting(db, k, d);
  const hasPh = !!(await g('placeholder_cover_data', ''));
  const cover = await getCoverCache(db);
  const F = ({ k, l, v }: { k: string; l: string; v: string }) => <label class="f">{l}<input type="number" name={k} min={0} max={365} value={v} required /></label>;
  return AL(c, '設定', (
    <Page narrow><h1 class="pt">設定</h1><p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a></p>
      <div class="box sans"><h2>貸出ルール</h2><form method="post" action="/admin/settings" class="stack"><Csrf token={csrf} />
        <F k="loan_days" l="貸出期間(日)" v={await g('loan_days', '14')} /><F k="renew_days" l="延長1回あたりの日数" v={await g('renew_days', '14')} /><F k="max_renewals" l="延長できる回数" v={await g('max_renewals', '2')} /><F k="max_loans" l="1人あたりの貸出上限冊数" v={await g('max_loans', '10')} />
        <div><button class="primary" type="submit">保存</button></div></form></div>
      <div class="box sans"><h2>サイトロゴ</h2><p class="muted" style="font-size:12px">ヘッダー、ブラウザのタブ、ホーム画面に追加したときのアイコンに使います。選んだ画像は正方形に調整します(余白は白)。追加済みのホーム画面のアイコンは、追加し直すと変わります。</p>
        <p class="logo-now"><img src={logoUrl()} alt="現在のロゴ" width="64" height="64" /><span class="muted">{hasCustomLogo() ? '現在: 設定した画像' : '現在: 標準のロゴ'}</span></p>
        <form method="post" action="/admin/settings/logo" enctype="multipart/form-data" class="stack"><Csrf token={csrf} /><input type="file" id="logoFile" name="file" accept="image/*" aria-label="ロゴの画像" />
          <div id="logoMsg" class="muted" role="status" style="font-size:12px"></div>
          <div class="hrow"><button class="primary" type="submit" id="logoSave">ロゴを保存</button>{hasCustomLogo() && <button class="secondary" type="submit" name="clear" value="1">標準に戻す</button>}</div></form></div>
      <div class="box sans"><h2>書影のキャッシュ期間</h2><p class="muted" style="font-size:12px">一度読み込んだ書影を保存しておく期間です(1分〜365日)。長いほど表示が速く、書影の差し替えが反映されるまでの時間も長くなります。短くした場合、端末に保存済みの書影は元の期限まで残ります。</p>
        <form method="post" action="/admin/settings/cover-cache" class="hrow"><Csrf token={csrf} />
          <input type="number" name="value" min={1} max={525600} value={cover.value} required aria-label="キャッシュ期間" style="width:120px" />
          <select name="unit" aria-label="単位" style="width:auto">{COVER_UNITS.map(([v, l]) => <option value={v} selected={v === cover.unit}>{l}</option>)}</select>
          <button class="primary" type="submit">保存</button></form></div>
      <div class="box sans"><h2>代替書影</h2><p class="muted" style="font-size:12px">全ての取得元で書影が取得できなかった場合に表示する画像(PNG/JPEG/WebP、200KBまで)。{hasPh ? '現在: 設定済み' : '現在: 標準の代替画像'}</p>
        <form method="post" action="/admin/settings/placeholder" enctype="multipart/form-data" class="stack"><Csrf token={csrf} /><input type="file" name="file" accept="image/png,image/jpeg,image/webp" /><div class="hrow"><button class="primary" type="submit">アップロード</button>{hasPh && <button class="secondary" type="submit" name="clear" value="1">標準に戻す</button>}</div></form></div>
    </Page>), ['/logo.js']);
});
admin2.post('/admin/settings', async (c) => {
  const f = await c.req.parseBody();
  for (const k of ['loan_days', 'renew_days', 'max_renewals', 'max_loans']) { const n = parseInt(String(f[k] ?? ''), 10); if (!Number.isInteger(n) || n < 0 || n > 365 || ((k === 'loan_days' || k === 'renew_days' || k === 'max_loans') && n < 1)) return go(c, '/admin/settings', undefined, `${k} の値が不正です`); await setSetting(c.env.DB, k, String(n)); }
  await audit(c.env.DB, c.get('user'), 'settings_update'); return go(c, '/admin/settings', '保存しました');
});
admin2.post('/admin/settings/logo', async (c) => {
  const f = await c.req.parseBody(), back = '/admin/settings';
  if (f.clear) { await saveLogo(c.env.DB, null); await audit(c.env.DB, c.get('user'), 'site_logo_clear'); return go(c, back, '標準のロゴに戻しました'); }
  const file = f.file; if (!(file instanceof File) || !file.size) return go(c, back, undefined, '画像を選択してください');
  if (file.size > LOGO_MAX_BYTES) return go(c, back, undefined, '画像が大きすぎます(600KBまで)');
  const png = new Uint8Array(await file.arrayBuffer());
  if (!isSquarePng(png)) return go(c, back, undefined, '正方形(192〜1024px)のPNGにできませんでした。JavaScriptを有効にして、画像を選び直してください');
  await saveLogo(c.env.DB, png); await audit(c.env.DB, c.get('user'), 'site_logo'); return go(c, back, 'ロゴを変更しました');
});
admin2.post('/admin/settings/cover-cache', async (c) => {
  const f = await c.req.parseBody(), value = String(f.value ?? '').trim(), unit = String(f.unit ?? '');
  if (!coverSeconds(value, unit)) return go(c, '/admin/settings', undefined, 'キャッシュ期間は1分〜365日の範囲で指定してください');
  await setCoverCache(c.env.DB, value, unit); await audit(c.env.DB, c.get('user'), 'cover_cache', undefined, { value, unit }); return go(c, '/admin/settings', '保存しました');
});
admin2.post('/admin/settings/placeholder', async (c) => {
  const f = await c.req.parseBody();
  if (f.clear) { await setSetting(c.env.DB, 'placeholder_cover_data', ''); return go(c, '/admin/settings', '標準に戻しました'); }
  const file = f.file; if (!(file instanceof File) || !file.size) return go(c, '/admin/settings', undefined, 'ファイルを選択してください');
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 200_000) return go(c, '/admin/settings', undefined, 'PNG/JPEG/WebPの200KB以下のみ使用できます(SVGは不可)');
  await setSetting(c.env.DB, 'placeholder_cover_data', `${file.type};${b64url(new Uint8Array(await file.arrayBuffer()))}`); await audit(c.env.DB, c.get('user'), 'placeholder_cover'); return go(c, '/admin/settings', '代替書影を更新しました');
});

// ================= メール配信 =================
const MAIL_KINDS: Record<string, string> = { manual: '手動', announcement: 'お知らせ', due_reminder: '返却期限', reservation_ready: '予約の順番', purchase_request: '購入リクエスト', request_arrived: '入荷', test: 'テスト', admin_invite: '管理者招待' };
const DIRECT_MAX = 10;
admin2.get('/admin/mail', async (c) => {
  const db = c.env.DB, csrf = c.get('csrf');
  const accs = (await db.prepare('SELECT id,label,kind,from_address,is_default FROM mail_accounts ORDER BY created_at').all<any>()).results;
  const tpls = (await db.prepare('SELECT * FROM mail_templates ORDER BY name').all<any>()).results;
  const logs = (await db.prepare('SELECT * FROM mail_log ORDER BY id DESC LIMIT 30').all<any>()).results;
  const users = (await db.prepare("SELECT id,display_name,email FROM users WHERE status='active' ORDER BY display_name").all<any>()).results;
  const picked = c.req.query('u') ?? '';
  const waiting = (await db.prepare("SELECT COUNT(*) n FROM mail_log WHERE status='queued'").first<{ n: number }>())?.n ?? 0;
  return AL(c, 'メール配信', (
    <Page><h1 class="pt">メール配信</h1><p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a></p>
      {accs.length === 0 && <div class="flash err" role="alert">送信アカウントがないため、メールは送られません(サイトの通知は届きます)。下のフォームから追加してください。</div>}
      <p class="notice">自動で送るメール: 予約の順番が回ってきたとき、返却期限の3日前、期限超過(週1回)、購入リクエストの受付(管理者へ)と入荷。お知らせは<a href="/admin/news">お知らせの投稿</a>で配信できます。</p>
      <h2 class="section-title">送信アカウント</h2>
      <div class="tablewrap"><table class="t"><tbody>{accs.length === 0 && <tr><td class="muted">未設定です。下のフォームから追加してください。</td></tr>}
        {accs.map((a) => <tr><td>{a.label}{a.is_default ? <span class="badge">既定</span> : null}</td><td>{({ gmail: 'Gmail(OAuth)', microsoft: 'Microsoft(OAuth)', smtp: 'SMTP' } as any)[a.kind]}</td><td>{a.from_address}</td>
          <td class="hrow"><form method="post" action={`/admin/mail/accounts/${a.id}/default`}><Csrf token={csrf} /><button class="secondary small" type="submit">既定にする</button></form><form method="post" action={`/admin/mail/accounts/${a.id}/test`}><Csrf token={csrf} /><button class="secondary small" type="submit">テスト送信(自分宛)</button></form>
            <form method="post" action={`/admin/mail/accounts/${a.id}/delete`} data-confirm="送信アカウントを削除します。"><Csrf token={csrf} /><button class="danger small" type="submit">削除</button></form></td></tr>)}</tbody></table></div>
      <div class="box sans" style="margin-top:14px"><h2>SMTPアカウントを追加</h2><form method="post" action="/admin/mail/accounts/smtp" class="stack" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr));max-width:none"><Csrf token={csrf} />
        <label class="f">表示名<input type="text" name="label" required /></label><label class="f">送信元アドレス<input type="email" name="from" required /></label><label class="f">ホスト<input type="text" name="host" required placeholder="smtp.example.com" /></label><label class="f">ポート<input type="number" name="port" value="587" required /></label>
        <label class="f">暗号化<select name="secure"><option value="starttls">STARTTLS(587)</option><option value="tls">TLS(465)</option><option value="none">なし(認証なしの環境のみ)</option></select></label>
        <label class="f">認証方式<select name="auth"><option value="PLAIN">PLAIN</option><option value="LOGIN">LOGIN</option><option value="none">認証なし</option></select></label>
        <label class="f">ユーザー名<input type="text" name="username" autocomplete="off" /></label><label class="f">パスワード<input type="password" name="password" autocomplete="new-password" /></label><div><button class="primary" type="submit">追加</button></div></form>
        <p class="muted" style="font-size:12px">資格情報はAES-GCMで暗号化して保存します(鍵は SECRET_KEY シークレット)。認証を使う場合はTLS/STARTTLSが必須です。</p></div>
      <div class="box sans"><h2>Gmail / Microsoft(OAuth 2.0)を追加</h2><form method="post" action="/admin/mail/oauth/start" class="stack" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr));max-width:none"><Csrf token={csrf} />
        <label class="f">種類<select name="kind"><option value="gmail">Gmail</option><option value="microsoft">Microsoft</option></select></label><label class="f">表示名<input type="text" name="label" required /></label><label class="f">送信元アドレス<input type="email" name="from" required /></label>
        <label class="f">OAuthクライアントID<input type="text" name="client_id" required autocomplete="off" /></label><label class="f">クライアントシークレット<input type="password" name="client_secret" required autocomplete="new-password" /></label><label class="f">Microsoftテナント(任意)<input type="text" name="tenant" placeholder="common" /></label><div><button class="primary" type="submit">認可して追加</button></div></form>
        <p class="muted" style="font-size:12px">ログイン用OIDCとは別のOAuthクライアントを使います。リダイレクトURIに <code>{baseUrl(c.env, c.req.url)}/admin/mail/oauth/callback</code> を登録してください。</p></div>
      <h2 class="section-title" id="send">送信</h2>
      <div class="box sans"><form method="post" action="/admin/mail/send" enctype="multipart/form-data" class="stack" style="max-width:none"><Csrf token={csrf} />
        <label class="f">宛先<select name="audience" id="audience"><option value="selected">選んだ利用者</option><option value="all">有効な全利用者</option><option value="overdue">期限超過の利用者</option><option value="custom">アドレスを直接入力</option></select></label>
        <fieldset class="userpick" id="userPick"><legend>利用者を選ぶ(<span id="pickCount">{users.some((x) => x.id === picked) ? 1 : 0}</span>人選択中)</legend>
          <input type="search" id="pickSearch" placeholder="名前・メールで検索" aria-label="利用者を検索" autocomplete="off" />
          <ul>{users.map((x) => <li data-q={`${x.display_name} ${x.email ?? ''}`.toLowerCase()}><label><input type="checkbox" name="u" value={x.id} checked={x.id === picked} /><span>{x.display_name || '(名前なし)'}<small>{x.email || 'メール未登録(サイトの通知のみ)'}</small></span></label></li>)}</ul></fieldset>
        <label class="f">宛先アドレス(カンマ/改行区切り)<textarea name="to" rows={2}></textarea></label>
        <label class="f">テンプレート<select name="tpl"><option value="">使用しない</option>{tpls.map((t) => <option value={t.id}>{t.name}</option>)}</select></label>
        <label class="f">件名<input type="text" name="subject" maxlength={200} /></label><label class="f">本文(<code>{'{{name}}'}</code> で利用者名を差し込み。HTMLメールで届きます)<textarea name="body" rows={6}></textarea></label>
        <label class="f" style="grid-auto-flow:column;justify-content:start;align-items:center"><input type="checkbox" name="html" value="1" style="width:auto" />本文をHTMLで書いた(チェックなしでも整形してHTMLメールにします)</label>
        <label class="f">添付ファイル(2MBまで)<input type="file" name="file" /></label><label class="f">送信アカウント<select name="account"><option value="">既定</option>{accs.map((a) => <option value={a.id}>{a.label}</option>)}</select></label>
        <p class="muted" style="font-size:12px;margin:0">同じ内容はBccで1通にまとめて送ります(受信者同士のアドレスは見えません)。<code>{'{{name}}'}</code>を使うと1人ずつになり、11人以上は順に送ります。{waiting > 0 && `現在の送信待ち: ${waiting}件`}</p>
        <div><button class="primary" type="submit">送信</button></div></form></div>
      <div class="box sans"><h2>テンプレート</h2><form method="post" action="/admin/mail/templates" class="stack" style="max-width:none"><Csrf token={csrf} /><label class="f">名前<input type="text" name="name" required /></label><label class="f">件名<input type="text" name="subject" required /></label><label class="f">本文<textarea name="body" rows={4} required></textarea></label>
        <label class="f" style="grid-auto-flow:column;justify-content:start;align-items:center"><input type="checkbox" name="html" value="1" style="width:auto" />HTML</label><div><button class="primary" type="submit">保存</button></div></form>
        {tpls.length > 0 && <ul class="list">{tpls.map((t) => <li><span>{t.name}<br /><span class="muted">{t.subject}</span></span><form method="post" action={`/admin/mail/templates/${t.id}/delete`}><Csrf token={csrf} /><button class="danger small" type="submit">削除</button></form></li>)}</ul>}</div>
      <h2 class="section-title">送信履歴</h2>
      <div class="tablewrap"><table class="t"><thead><tr><th>日時(UTC)</th><th>宛先</th><th>件名</th><th>種別</th><th>状態</th><th>回数</th><th></th></tr></thead><tbody>{logs.map((l) => <tr><td>{l.created_at}</td><td>{l.to_address}</td><td>{l.subject}</td><td>{MAIL_KINDS[l.kind] ?? l.kind}</td><td>{l.status === 'sent' ? <span class="badge">送信済み</span> : l.status === 'failed' ? <span class="badge bad" title={l.error ?? ''}>失敗</span> : <span class="badge gray">待機</span>}{l.error && <div class="muted" style="font-size:11px">{String(l.error).slice(0, 100)}</div>}</td><td>{l.attempts}</td>
        <td>{l.status === 'failed' && <form method="post" action={`/admin/mail/log/${l.id}/retry`}><Csrf token={csrf} /><button class="secondary small" type="submit">再試行</button></form>}</td></tr>)}</tbody></table></div>
    </Page>), ['/app.js', '/mailpick.js']);
});
admin2.post('/admin/mail/accounts/smtp', async (c) => {
  const f = await c.req.parseBody(), s = (k: string) => String(f[k] ?? '').trim();
  const port = parseInt(s('port'), 10), secure = s('secure') as any, auth = s('auth') as any;
  if (!s('host') || !(port > 0 && port < 65536) || !['tls', 'starttls', 'none'].includes(secure) || !['PLAIN', 'LOGIN', 'none'].includes(auth)) return go(c, '/admin/mail', undefined, '入力内容が不正です');
  if (auth !== 'none' && secure === 'none') return go(c, '/admin/mail', undefined, '認証を使う場合は TLS または STARTTLS を選択してください');
  if (/[\r\n]/.test(s('from'))) return go(c, '/admin/mail', undefined, '送信元アドレスが不正です');
  const enc = await sealSecret(c.env, { kind: 'smtp', host: s('host'), port, secure, auth, username: s('username'), password: String(f.password ?? '') });
  const first = !(await c.env.DB.prepare('SELECT 1 FROM mail_accounts LIMIT 1').first());
  await c.env.DB.prepare('INSERT INTO mail_accounts(id,label,kind,from_address,secret_enc,is_default) VALUES(?,?,?,?,?,?)').bind(uuid(), s('label').slice(0, 60), 'smtp', s('from'), enc, first ? 1 : 0).run();
  await audit(c.env.DB, c.get('user'), 'mail_account_add', 'smtp'); return go(c, '/admin/mail', '送信アカウントを追加しました');
});
admin2.post('/admin/mail/oauth/start', async (c) => {
  const f = await c.req.parseBody(), s = (k: string) => String(f[k] ?? '').trim(); const kind = s('kind');
  if (!['gmail', 'microsoft'].includes(kind) || !s('client_id') || !s('client_secret') || /[\r\n]/.test(s('from'))) return go(c, '/admin/mail', undefined, '入力内容が不正です');
  const state = randomToken(24), verifier = randomToken(48), tenant = s('tenant') || 'common';
  const payload = await sealSecret(c.env, { kind: kind as any, clientId: s('client_id'), clientSecret: s('client_secret'), refreshToken: '', tenant } as any);
  await c.env.DB.prepare("DELETE FROM oauth_states WHERE expires_at<datetime('now')").run();
  await c.env.DB.prepare('INSERT INTO oauth_states(state_hash,nonce,code_verifier,provider,purpose,user_id,return_to,payload,expires_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(await sha256Hex(state), JSON.stringify({ label: s('label').slice(0, 60), from: s('from') }), verifier, kind, 'mail', c.get('user')!.id, '/admin/mail', payload, addMs(10 * 60_000)).run();
  const redirect = baseUrl(c.env, c.req.url) + '/admin/mail/oauth/callback';
  const u = new URL(kind === 'gmail' ? 'https://accounts.google.com/o/oauth2/v2/auth' : `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`);
  u.search = new URLSearchParams({ client_id: s('client_id'), response_type: 'code', redirect_uri: redirect, state, code_challenge: await sha256B64url(verifier), code_challenge_method: 'S256',
    scope: kind === 'gmail' ? 'https://www.googleapis.com/auth/gmail.send' : 'https://graph.microsoft.com/Mail.Send offline_access', ...(kind === 'gmail' ? { access_type: 'offline', prompt: 'consent' } : { prompt: 'consent' }) }).toString();
  return c.redirect(u.toString());
});
admin2.get('/admin/mail/oauth/callback', async (c) => {
  const code = c.req.query('code'), state = c.req.query('state'); if (!code || !state) return go(c, '/admin/mail', undefined, '認可が完了しませんでした');
  const row = await c.env.DB.prepare("DELETE FROM oauth_states WHERE state_hash=? AND purpose='mail' AND user_id=? AND expires_at>datetime('now') RETURNING *").bind(await sha256Hex(state), c.get('user')!.id).first<any>();
  if (!row) return go(c, '/admin/mail', undefined, '認可の有効期限が切れたか不正な要求です');
  const { openSecret } = await import('../lib/mail'); const sec: any = await openSecret(c.env, row.payload); const meta = JSON.parse(row.nonce);
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: baseUrl(c.env, c.req.url) + '/admin/mail/oauth/callback', client_id: sec.clientId, client_secret: sec.clientSecret, code_verifier: row.code_verifier });
  const r = await fetch(sec.kind === 'gmail' ? 'https://oauth2.googleapis.com/token' : `https://login.microsoftonline.com/${sec.tenant || 'common'}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  const j: any = r.ok ? await r.json() : null; if (!j?.refresh_token) return go(c, '/admin/mail', undefined, 'リフレッシュトークンを取得できませんでした(同意画面で「オフラインアクセス」を許可してください)');
  const enc = await sealSecret(c.env, { ...sec, refreshToken: j.refresh_token });
  const first = !(await c.env.DB.prepare('SELECT 1 FROM mail_accounts LIMIT 1').first());
  await c.env.DB.prepare('INSERT INTO mail_accounts(id,label,kind,from_address,secret_enc,is_default) VALUES(?,?,?,?,?,?)').bind(uuid(), meta.label, sec.kind, meta.from, enc, first ? 1 : 0).run();
  await audit(c.env.DB, c.get('user'), 'mail_account_add', sec.kind); return go(c, '/admin/mail', '送信アカウントを追加しました');
});
admin2.post('/admin/mail/accounts/:id/default', async (c) => { await c.env.DB.batch([c.env.DB.prepare('UPDATE mail_accounts SET is_default=0'), c.env.DB.prepare('UPDATE mail_accounts SET is_default=1 WHERE id=?').bind(c.req.param('id'))]); return go(c, '/admin/mail', '既定を変更しました'); });
admin2.post('/admin/mail/accounts/:id/delete', async (c) => { await c.env.DB.prepare('DELETE FROM mail_accounts WHERE id=?').bind(c.req.param('id')).run(); await audit(c.env.DB, c.get('user'), 'mail_account_delete', c.req.param('id')); return go(c, '/admin/mail', '削除しました'); });
admin2.post('/admin/mail/accounts/:id/test', async (c) => {
  const me = c.get('user')!; if (!me.email) return go(c, '/admin/mail', undefined, 'あなたのメールアドレスが未登録です');
  const r = await sendLogged(c.env, c.req.param('id'), { to: [me.email], subject: `【${c.env.APP_NAME}】テスト送信`, text: 'このメールは送信アカウントのテストです。\n' }, 'test'); return r.ok ? go(c, '/admin/mail', 'テストメールを送信しました') : go(c, '/admin/mail', undefined, '送信失敗: ' + r.error);
});
admin2.post('/admin/mail/templates', async (c) => { const f = await c.req.parseBody(); await c.env.DB.prepare('INSERT INTO mail_templates(id,name,subject,body,is_html) VALUES(?,?,?,?,?)').bind(uuid(), String(f.name).slice(0, 60), String(f.subject).slice(0, 200), String(f.body).slice(0, 20000), f.html ? 1 : 0).run(); return go(c, '/admin/mail', 'テンプレートを保存しました'); });
admin2.post('/admin/mail/templates/:id/delete', async (c) => { await c.env.DB.prepare('DELETE FROM mail_templates WHERE id=?').bind(c.req.param('id')).run(); return go(c, '/admin/mail', '削除しました'); });
admin2.post('/admin/mail/log/:id/retry', async (c) => { const r = await retryMail(c.env, Number(c.req.param('id'))); return r.ok ? go(c, '/admin/mail', '再送しました') : go(c, '/admin/mail', undefined, '再送失敗: ' + r.error); });
const esc = (s: string) => s.replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[x]!));
admin2.post('/admin/mail/send', async (c) => {
  const f = await c.req.parseBody({ all: true }), db = c.env.DB; let subject = String(f.subject ?? '').trim(), body = String(f.body ?? ''), isHtml = !!f.html;
  if (f.tpl) { const t = await db.prepare('SELECT * FROM mail_templates WHERE id=?').bind(String(f.tpl)).first<any>(); if (t) { subject = subject || t.subject; body = body || t.body; isHtml = isHtml || !!t.is_html; } }
  if (!subject || !body) return go(c, '/admin/mail', undefined, '件名と本文を入力してください');
  const aud = String(f.audience); let targets: { id?: string; email: string | null; name: string }[] = [];
  if (aud === 'all') targets = (await db.prepare("SELECT id,email,display_name name FROM users WHERE status='active'").all<any>()).results;
  else if (aud === 'overdue') targets = (await db.prepare("SELECT DISTINCT u.id,u.email,u.display_name name FROM loans l JOIN users u ON u.id=l.user_id WHERE l.returned_at IS NULL AND l.due_date<date('now','+9 hours') AND u.status='active'").all<any>()).results;
  else if (aud === 'selected') {
    const ids = [f.u ?? []].flat().map(String);
    targets = (await db.prepare("SELECT id,email,display_name name FROM users WHERE id IN (SELECT value FROM json_each(?)) AND status='active'").bind(JSON.stringify(ids)).all<any>()).results;
  }
  else {
    targets = String(f.to ?? '').split(/[,\s;]+/).filter(Boolean).map((e) => ({ email: e, name: '' }));
    const bad = targets.find((t) => !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(t.email!)); if (bad) return go(c, '/admin/mail', undefined, `宛先が不正です: ${bad.email}`);
  }
  if (!targets.length) return go(c, '/admin/mail', undefined, '宛先がありません'); if (targets.length > 200) return go(c, '/admin/mail', undefined, '一度に送信できるのは200件までです');
  let att: Attachment[] | undefined; const file = f.file;
  if (file instanceof File && file.size) { if (file.size > 2_000_000) return go(c, '/admin/mail', undefined, '添付ファイルは2MBまでです'); att = [{ filename: file.name, contentType: file.type || 'application/octet-stream', data: new Uint8Array(await file.arrayBuffer()) }]; }
  const account = String(f.account || '') || null;
  const render = (name: string) => {
    const vars = { name: name || 'ご利用者' }; const txt = renderTemplate(body, vars);
    return { subject: renderTemplate(subject, vars), ...(isHtml ? { html: renderTemplate(body, { name: esc(vars.name) }), text: txt.replace(/<[^>]+>/g, '') } : { text: txt }) };
  };
  // 利用者にはサイト内の通知にも残す(直接入力したアドレスは、同じアドレスの利用者がいれば)
  const members = aud === 'custom'
    ? (await db.prepare("SELECT id,email,display_name name FROM users WHERE status='active' AND lower(email) IN (SELECT lower(value) FROM json_each(?))").bind(JSON.stringify(targets.map((t) => t.email))).all<{ id: string; name: string }>()).results
    : targets as { id: string; name: string }[];
  const mails = targets.filter((t) => t.email).map((t) => ({ to: t.email!, ...render(t.name) }));
  // 内容が同じ宛先は1通(Bcc)にまとめる。本文に {{name}} があると1人ずつになる
  const groups = groupMails(mails);
  if (groups.length > DIRECT_MAX && att) return go(c, '/admin/mail', undefined, `本文が人ごとに違うメールに添付を付けられるのは${DIRECT_MAX}人までです`);
  if (groups.length > DIRECT_MAX && body.length > 20000) return go(c, '/admin/mail', undefined, '本文は2万文字までです');
  if (members.length) await db.batch(members.map((t) => { const m = render(t.name); return noticeStmt(db, t.id, { kind: aud === 'all' ? 'broadcast' : 'manual', title: m.subject, body: m.text + (file instanceof File && file.size ? '\n\n(添付ファイルはメールをご覧ください)' : '') }); }));
  const noted = members.length ? `サイトの通知は${members.length}人に届けました` : '';
  if (!mails.length || !(await hasMailAccount(db))) {
    await audit(db, c.get('user'), 'mail_send', undefined, { notified: members.length });
    return noted ? go(c, '/admin/mail', `${noted}(${mails.length ? '送信アカウントがないため' : 'メールアドレスがないため'}、メールは送っていません)`) : go(c, '/admin/mail', undefined, '送信アカウントが設定されていません');
  }
  if (groups.length > DIRECT_MAX) {
    await queueMails(db, mails, 'manual', account);
    await audit(db, c.get('user'), 'mail_send', undefined, { queued: mails.length });
    c.executionCtx.waitUntil(flushMailQueue(c.env, 5));
    return go(c, '/admin/mail', `${mails.length}件を送信待ちにしました。順に送ります(状況は送信履歴で確認できます)`);
  }
  const { ok, ng, error: firstErr } = await sendNow(c.env, account, groups, 'manual', att);
  await audit(db, c.get('user'), 'mail_send', undefined, { ok, ng });
  return ng ? go(c, '/admin/mail', undefined, `${ok}件送信、${ng}件失敗: ${firstErr}(送信履歴から再試行できます。添付は再試行に含まれません)`) : go(c, '/admin/mail', `${ok}件を送信しました`);
});

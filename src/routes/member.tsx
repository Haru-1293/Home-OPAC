import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { Layout, Page, Csrf, fmtDate } from '../views/layout';
import { REQUEST_STATUS, type RequestStatus } from '../lib/requests';
import { requireUser } from '../middleware';
import { flashRedirect } from '../lib/flash';
import { enabledProviders } from '../lib/auth';
import { renewItem, reserve, cancelReservation } from '../lib/circulation';
import { formatControl } from '../lib/control';
import { code128Svg } from '../lib/code128';
import { qrSvg } from '../lib/qr';
import { jstDate, audit } from '../lib/db';
import { lookupIsbn } from '../lib/books';
import { normalizeIsbn } from '../lib/isbn';
import { parseMagazineJan, upsertMagazineIssue } from '../lib/magazine';
import { uuid } from '../lib/crypto';
import { upsertManifestation } from '../lib/catalog';
import { loginMethodCount } from '../lib/passkey';

export const member = new Hono<AppEnv>();
member.use('/my-library/*', requireUser); member.use('/my-library', requireUser);

const back = (c: any, path: string, m?: string, e?: string) => flashRedirect(c, path, m, e);

member.get('/my-library', async (c) => {
  const u = c.get('user')!, db = c.env.DB, today = jstDate();
  const loans = (await db.prepare(`SELECT i.control_number,m.title,m.id mid,l.due_date,l.renewals FROM loans l JOIN items i ON i.id=l.item_id LEFT JOIN manifestations m ON m.id=i.manifestation_id WHERE l.user_id=? AND l.returned_at IS NULL ORDER BY l.due_date`).bind(u.id).all<any>()).results;
  const resv = (await db.prepare(`SELECT r.id,r.status,m.title,m.id mid,(SELECT COUNT(*) FROM reservations x WHERE x.manifestation_id=r.manifestation_id AND x.status IN ('waiting','ready') AND x.created_at<=r.created_at AND x.id<>r.id) ahead FROM reservations r JOIN manifestations m ON m.id=r.manifestation_id WHERE r.user_id=? AND r.status IN ('waiting','ready') ORDER BY r.created_at`).bind(u.id).all<any>()).results;
  const wish = (await db.prepare(`SELECT w.id,w.memo,w.priority,m.id mid,m.title,m.authors,m.isbn13,(SELECT COUNT(*) FROM items i WHERE i.manifestation_id=m.id AND i.status<>'withdrawn') owned FROM wishlist w JOIN manifestations m ON m.id=w.manifestation_id WHERE w.user_id=? ORDER BY w.priority, w.created_at DESC`).bind(u.id).all<any>()).results;
  const reqs = (await db.prepare('SELECT id,title,authors,price,memo,status,reply,created_at FROM purchase_requests WHERE user_id=? ORDER BY created_at DESC, rowid DESC LIMIT 50').bind(u.id).all<any>()).results;
  const ids = (await db.prepare('SELECT id,provider,email,created_at FROM identities WHERE user_id=? ORDER BY created_at').bind(u.id).all<any>()).results;
  const pks = (await db.prepare('SELECT id,name,device_type,backed_up,created_at,last_used_at FROM passkeys WHERE user_id=? ORDER BY created_at').bind(u.id).all<any>()).results;
  const sess = (await db.prepare("SELECT id_hash,created_at,user_agent FROM sessions WHERE user_id=? AND expires_at>datetime('now') ORDER BY created_at DESC").bind(u.id).all<any>()).results;
  const csrf = c.get('csrf'), cur = c.get('sessionHash');
  const provs = enabledProviders(c.env);
  const origin = new URL(c.req.url).origin;
  void origin;
  const pr = ['', '高', '中', '低'];
  return c.html(<Layout title="マイライブラリ" user={u} csrf={csrf} active="my" appName={c.env.APP_NAME} scripts={["/app.js", "/passkey.js", "/scanner.js", "/wishscan.js", "/reqscan.js"]} ok={c.get('flash')?.ok} err={c.get('flash')?.err}>
    <Page>
      <h1 class="pt">マイライブラリ</h1>
      <h2 class="section-title" id="loans">貸出中の本</h2>
      {loans.length === 0 ? <p class="sans muted">貸出中の本はありません。</p> : <div class="tablewrap"><table class="t myloans"><thead><tr><th>管理番号</th><th>書名</th><th>返却期限</th><th>延長回数</th><th></th></tr></thead><tbody>
        {loans.map((l) => <tr><td>{formatControl(l.control_number)}</td><td>{l.mid ? <a href={`/books/${l.mid}`}>{l.title}</a> : l.title}</td><td>{l.due_date} {l.due_date < today && <span class="badge bad">期限超過</span>}</td><td>{l.renewals}</td>
          <td><form method="post" action={`/my-library/renew/${l.control_number}`}><Csrf token={csrf} /><button class="secondary small" type="submit">延長する</button></form></td></tr>)}</tbody></table></div>}
      <h2 class="section-title" id="reservations">予約した本</h2>
      {resv.length === 0 ? <p class="sans muted">予約はありません。</p> : <div class="tablewrap"><table class="t myresv"><tbody>
        {resv.map((r) => <tr><td><a href={`/books/${r.mid}`}>{r.title}</a></td><td>{r.status === 'ready' ? <span class="badge">受取可能</span> : <span class="badge loan">待ち順 {r.ahead + 1} 番目</span>}</td>
          <td><form method="post" action={`/my-library/reservations/${r.id}/cancel`}><Csrf token={csrf} /><button class="secondary small" type="submit">取り消す</button></form></td></tr>)}</tbody></table></div>}
      <h2 class="section-title" id="card">貸出カード</h2>
      <div class="cardview sans"><strong>{u.displayName}</strong>
        <div style="width:150px;margin:12px auto" dangerouslySetInnerHTML={{ __html: qrSvg(u.cardId) }} />
        <div dangerouslySetInnerHTML={{ __html: code128Svg(u.cardId, { height: 54, module: 2, label: true }) }} />
        <p class="muted" style="font-size:12px">貸出時にこの画面を提示するか印刷してください。カードには個人情報は含まれません。</p>
        <button class="secondary noprint" type="button" data-print>印刷する</button></div>
      <h2 class="section-title" id="wishlist">気になった本</h2>
      <div class="wishscan noprint">
        <button class="secondary" type="button" id="wishCamBtn">バーコードを読み取って追加</button>
        <div id="wishCamWrap" class="cam wide" hidden><video id="wishVideo" playsinline muted></video><div class="frame wide"></div></div>
        <p id="wishHint" class="muted" role="status"></p>
        <ul class="list" id="wishScanned"></ul>
        <button class="primary" type="button" id="wishReload" hidden>下の一覧に反映する</button>
      </div>
      <form method="post" action="/my-library/wishlist/add" class="stack wishform">
        <Csrf token={csrf} />
        <label class="f">ISBN・雑誌の番号<input type="text" name="isbn" id="wishIsbn" autocomplete="off" required placeholder="978-4-..." /></label><label class="f">メモ<input type="text" name="memo" maxlength={200} /></label>
        <label class="f">優先度<select name="priority"><option value="1">高</option><option value="2" selected>中</option><option value="3">低</option></select></label><button class="primary" type="submit">追加</button></form>
      <p class="notice">未所有の本を保存する個人リストです。登録しただけでは管理者に届きません。買ってほしい本は「購入をリクエスト」を押してください。</p>
      {wish.length > 0 && <div class="tablewrap"><table class="t mywish"><tbody>{wish.map((w) => <tr><td><img src={`/cover/${w.mid}`} alt="" width="42" height="60" style="object-fit:cover" loading="lazy" /></td>
        <td><strong>{w.title}</strong><br /><span class="muted">{w.authors}{w.isbn13 ? ` / ${w.isbn13}` : ''}</span>{w.owned > 0 && <> <a class="badge" href={`/books/${w.mid}`}>蔵書あり</a></>}</td>
        <td><form method="post" action={`/my-library/wishlist/${w.id}/update`} class="hrow"><Csrf token={csrf} /><select name="priority" aria-label="優先度">{[1, 2, 3].map((p) => <option value={p} selected={w.priority === p}>{pr[p]}</option>)}</select><input type="text" name="memo" value={w.memo} maxlength={200} aria-label="メモ" /><button class="secondary small" type="submit">保存</button></form></td>
        <td><form method="post" action={`/my-library/wishlist/${w.id}/delete`}><Csrf token={csrf} /><button class="danger small" type="submit">削除</button></form>{w.owned === 0 && <form method="post" action={`/my-library/wishlist/${w.id}/request`}><Csrf token={csrf} /><button class="secondary small" type="submit">購入をリクエスト</button></form>}</td></tr>)}</tbody></table></div>}
      <h2 class="section-title" id="requests">購入リクエスト</h2>
      <p class="sans muted">買ってほしい本を管理者に伝えます。ISBNがあれば書名は自動で入ります。</p>
      <div class="wishscan noprint">
        <button class="secondary" type="button" id="reqCamBtn">バーコードを読み取る</button>
        <div id="reqCamWrap" class="cam wide" hidden><video id="reqVideo" playsinline muted></video><div class="frame wide"></div></div>
        <p id="reqHint" class="muted" role="status"></p>
      </div>
      <form method="post" action="/my-library/requests" class="stack"><Csrf token={csrf} />
        <label class="f">ISBN(任意)<input type="text" name="isbn" id="reqIsbn" autocomplete="off" placeholder="978-4-..." /></label>
        <label class="f">書名(ISBNがないとき)<input type="text" name="title" maxlength={300} /></label>
        <label class="f">ひとこと(任意)<input type="text" name="memo" maxlength={200} /></label>
        <div><button class="primary" type="submit">リクエストする</button></div></form>
      {reqs.map((r) => <div class="box sans reqcard">
        <p class="reqtitle"><span class={`badge${r.status === 'declined' ? ' gray' : r.status === 'planned' ? ' loan' : ''}`}>{REQUEST_STATUS[r.status as RequestStatus]}</span> <strong>{r.title}</strong></p>
        <p class="muted">{[r.authors, r.price ? `${r.price.toLocaleString('ja-JP')}円(本体)` : '', fmtDate(r.created_at)].filter(Boolean).join(' / ')}</p>
        {r.memo && <p>{r.memo}</p>}
        {r.reply && <p>管理者から: {r.reply}</p>}
        <form method="post" action={`/my-library/requests/${r.id}/delete`} data-confirm="このリクエストを削除します。よろしいですか?"><Csrf token={csrf} /><button class="danger small" type="submit">{r.status === 'pending' || r.status === 'planned' ? '取り消す' : '削除'}</button></form>
      </div>)}
      <h2 class="section-title" id="settings">利用者設定</h2>
      <div class="box sans"><h2>連携アカウント</h2>
        <ul class="list">{ids.map((i) => <li><span>{i.provider === 'google' ? 'Google' : 'Microsoft'}　<span class="muted">{i.email ?? ''}</span></span>
          {ids.length + pks.length > 1 && <form method="post" action={`/my-library/unlink/${i.id}`}><Csrf token={csrf} /><button class="danger small" type="submit">連携解除</button></form>}</li>)}</ul>
        <div class="hrow" style="margin-top:12px">{provs.filter((p) => !ids.some((i) => i.provider === p.id)).map((p) => <a class="secondary small" href={`/auth/start/${p.id}?purpose=link`}>{p.label}を連携</a>)}</div>
        <p class="muted" style="font-size:12px">メールアドレスが同じでも自動では統合されません。連携はログイン中にここから行います。</p></div>
      <div class="box sans"><h2>パスキー</h2>
        <p class="muted" style="font-size:12px">このサイト専用のパスキーを追加すると、指紋・顔・PINなどでGoogle/Microsoftを介さずにログインできます(パスワードではありません)。ログイン画面の「パスキーでログイン」から使えます。パスキーはこのサイトのドメインに紐づきます。</p>
        <ul class="list">{pks.length === 0 && <li class="muted">登録済みのパスキーはありません。</li>}{pks.map((k) => <li><span>{k.name}{k.backed_up ? <span class="badge">同期あり</span> : null}<br /><span class="muted">登録 {String(k.created_at).slice(0, 10)}{k.last_used_at ? ` / 最終利用 ${String(k.last_used_at).slice(0, 10)}` : ''}</span></span>
          <span class="hrow"><form method="post" action={`/my-library/passkeys/${k.id}/rename`} class="hrow"><Csrf token={csrf} /><input type="text" name="name" value={k.name} maxlength={40} style="width:150px" aria-label="パスキー名" /><button class="secondary small" type="submit">名前変更</button></form>
            <form method="post" action={`/my-library/passkeys/${k.id}/delete`} data-confirm="このパスキーを削除します。よろしいですか?"><Csrf token={csrf} /><button class="danger small" type="submit">削除</button></form></span></li>)}</ul>
        <div class="hrow" style="margin-top:12px"><input type="text" id="pkName" placeholder="名前(例: iPhone)" maxlength={40} style="max-width:220px" aria-label="新しいパスキーの名前" /><button type="button" class="primary small" id="pkAdd" hidden>パスキーを追加</button><span id="pkMsg" class="muted" role="status"></span></div></div>
      <div class="box sans"><h2>表示名</h2><form method="post" action="/my-library/profile" class="stack"><Csrf token={csrf} /><label class="f">表示名<input type="text" name="name" value={u.displayName} maxlength={60} required /></label><div><button class="primary" type="submit">保存</button></div></form></div>
      <div class="box sans"><h2>ログイン中の端末(セッション)</h2><ul class="list">{sess.map((s) => <li><span>{String(s.created_at)} {s.id_hash === cur && <span class="badge">この端末</span>}<br /><span class="muted">{(s.user_agent || '').slice(0, 80)}</span></span>
        {s.id_hash !== cur && <form method="post" action="/my-library/sessions/revoke"><Csrf token={csrf} /><input type="hidden" name="h" value={s.id_hash} /><button class="danger small" type="submit">終了</button></form>}</li>)}</ul></div>
    </Page></Layout>);
});

member.post('/my-library/renew/:n', async (c) => {
  const u = c.get('user')!; const r = await renewItem(c.env.DB, Number(c.req.param('n')), u, u.id);
  return r.ok ? back(c, '/my-library', `「${r.title}」を延長しました(返却期限 ${r.due})`) : back(c, '/my-library', undefined, r.error);
});
member.post('/my-library/reserve/:mid', async (c) => {
  const u = c.get('user')!; const r = await reserve(c.env.DB, c.req.param('mid'), u.id);
  return r.ok ? back(c, '/my-library', '予約しました') : back(c, '/books/' + c.req.param('mid'), undefined, r.error);
});
member.post('/my-library/reservations/:id/cancel', async (c) => {
  const u = c.get('user')!; const r = await cancelReservation(c.env.DB, c.req.param('id'), u.id, false);
  return r.ok ? back(c, '/my-library', '予約を取り消しました') : back(c, '/my-library', undefined, r.error);
});
/** ISBNから「気になった本」に追加(フォームとカメラ読み取りで共用)。所蔵は作らない */
async function addWish(db: D1Database, googleKey: string | undefined, userId: string, raw: string, memo: string, priority: string): Promise<{ ok: true; title: string } | { ok: false; error: string }> {
  const mag = parseMagazineJan(raw), isbn = mag ? null : normalizeIsbn(raw);
  if (!mag && !isbn) return { ok: false, error: 'ISBNが正しくありません' };
  let m = mag ? await upsertMagazineIssue(db, mag, '') : await db.prepare('SELECT id,title FROM manifestations WHERE isbn13=?').bind(isbn).first<{ id: string; title: string }>();
  if (mag && !m) return { ok: false, error: 'この雑誌はまだ登録されていません。管理者が一度登録すると読み取れるようになります' };
  if (!m && isbn) {
    const report: string[] = [];
    const b = await lookupIsbn(isbn, report, googleKey);
    if (!b) return { ok: false, error: `書誌情報を取得できませんでした(${report.join(' / ')})` };
    m = { id: await upsertManifestation(db, b), title: b.title };
  }
  if (!m) return { ok: false, error: '追加できませんでした' };
  const pr = Math.min(3, Math.max(1, parseInt(priority, 10) || 2));
  try { await db.prepare('INSERT INTO wishlist(id,user_id,manifestation_id,memo,priority) VALUES(?,?,?,?,?)').bind(uuid(), userId, m.id, memo.slice(0, 200), pr).run(); }
  catch { return { ok: false, error: `「${m.title}」は既に登録されています` }; }
  return { ok: true, title: m.title };
}
member.post('/my-library/wishlist/add', async (c) => {
  const u = c.get('user')!, f = await c.req.parseBody();
  const r = await addWish(c.env.DB, c.env.GOOGLE_BOOKS_API_KEY, u.id, String(f.isbn ?? ''), String(f.memo ?? ''), String(f.priority ?? '2'));
  return r.ok ? back(c, '/my-library', `「${r.title}」を気になった本に追加しました`) : back(c, '/my-library', undefined, r.error);
});
member.post('/my-library/wishlist/add-one', async (c) => {
  const u = c.get('user')!;
  let f: any; try { f = await c.req.json(); } catch { return c.json({ ok: false, error: '不正なリクエストです' }, 400); }
  return c.json(await addWish(c.env.DB, c.env.GOOGLE_BOOKS_API_KEY, u.id, String(f?.isbn ?? ''), '', String(f?.priority ?? '2')));
});
member.post('/my-library/wishlist/:id/update', async (c) => {
  const u = c.get('user')!, f = await c.req.parseBody();
  await c.env.DB.prepare('UPDATE wishlist SET memo=?, priority=? WHERE id=? AND user_id=?').bind(String(f.memo ?? '').slice(0, 200), Math.min(3, Math.max(1, parseInt(String(f.priority ?? '2'), 10) || 2)), c.req.param('id'), u.id).run();
  return back(c, '/my-library', '保存しました');
});
member.post('/my-library/wishlist/:id/delete', async (c) => {
  const u = c.get('user')!; await c.env.DB.prepare('DELETE FROM wishlist WHERE id=? AND user_id=?').bind(c.req.param('id'), u.id).run(); return back(c, '/my-library', '削除しました');
});
member.post('/my-library/profile', async (c) => {
  const u = c.get('user')!, f = await c.req.parseBody(); const n = String(f.name ?? '').trim().slice(0, 60);
  if (!n) return back(c, '/my-library', undefined, '表示名を入力してください');
  await c.env.DB.prepare('UPDATE users SET display_name=? WHERE id=?').bind(n, u.id).run(); return back(c, '/my-library', '保存しました');
});
member.post('/my-library/unlink/:id', async (c) => {
  const u = c.get('user')!;
  if ((await loginMethodCount(c.env.DB, u.id)) <= 1) return back(c, '/my-library', undefined, '最後のログイン手段は解除できません');
  await c.env.DB.prepare('DELETE FROM identities WHERE id=? AND user_id=?').bind(c.req.param('id'), u.id).run();
  await audit(c.env.DB, u, 'identity_unlink', c.req.param('id')); return back(c, '/my-library', '連携を解除しました');
});
member.post('/my-library/sessions/revoke', async (c) => {
  const u = c.get('user')!, f = await c.req.parseBody();
  await c.env.DB.prepare('DELETE FROM sessions WHERE id_hash=? AND user_id=? AND id_hash<>?').bind(String(f.h ?? ''), u.id, c.get('sessionHash') ?? '').run(); return back(c, '/my-library', 'セッションを終了しました');
});

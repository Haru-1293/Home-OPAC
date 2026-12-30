/** 購入リクエストの画面と操作(利用者の受付は /my-library/requests、管理は /admin/requests) */
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { Page, Csrf, fmtDate } from '../views/layout';
import { requireAdmin, requireUser } from '../middleware';
import { flashRedirect } from '../lib/flash';
import { audit } from '../lib/db';
import { createRequest, notifyNewRequest, notifyArrived, REQUEST_STATUS, type RequestStatus } from '../lib/requests';
import { AL } from './admin';

export const requests = new Hono<AppEnv>();
const MY = '/my-library#requests';

requests.post('/my-library/requests', requireUser, async (c) => {
  const f = await c.req.parseBody(), u = c.get('user')!;
  const r = await createRequest(c.env, u.id, { isbn: String(f.isbn ?? ''), title: String(f.title ?? ''), authors: String(f.authors ?? ''), memo: String(f.memo ?? '') });
  if (!r.ok) return flashRedirect(c, MY, undefined, r.error);
  c.executionCtx.waitUntil(notifyNewRequest(c.env, r.id));
  return flashRedirect(c, MY, `「${r.title}」をリクエストしました`);
});
/** 気になった本の一覧からリクエストする */
requests.post('/my-library/wishlist/:id/request', requireUser, async (c) => {
  const u = c.get('user')!;
  const w = await c.env.DB.prepare('SELECT w.memo,m.isbn13,m.jan,m.title,m.authors FROM wishlist w JOIN manifestations m ON m.id=w.manifestation_id WHERE w.id=? AND w.user_id=?').bind(c.req.param('id'), u.id).first<any>();
  if (!w) return flashRedirect(c, MY, undefined, '本が見つかりません');
  const r = await createRequest(c.env, u.id, { isbn: w.isbn13 ?? w.jan ?? '', title: w.title, authors: w.authors, memo: w.memo });
  if (!r.ok) return flashRedirect(c, MY, undefined, r.error);
  c.executionCtx.waitUntil(notifyNewRequest(c.env, r.id));
  return flashRedirect(c, MY, `「${r.title}」をリクエストしました`);
});
requests.post('/my-library/requests/:id/delete', requireUser, async (c) => {
  await c.env.DB.prepare('DELETE FROM purchase_requests WHERE id=? AND user_id=?').bind(c.req.param('id'), c.get('user')!.id).run();
  return flashRedirect(c, MY, 'リクエストを削除しました');
});

const FILTERS = [['open', '受付中', "r.status IN ('pending','planned')"], ['arrived', '入荷', "r.status='arrived'"], ['declined', '見送り', "r.status='declined'"]] as const;

requests.get('/admin/requests', requireAdmin, async (c) => {
  const f = FILTERS.find((x) => x[0] === c.req.query('s')) ?? FILTERS[0], csrf = c.get('csrf');
  const rows = (await c.env.DB.prepare(`SELECT r.*,u.display_name FROM purchase_requests r JOIN users u ON u.id=r.user_id WHERE ${f[2]} ORDER BY ${f[0] === 'open' ? 'r.created_at' : 'r.updated_at DESC'} LIMIT 100`).all<any>()).results;
  return AL(c, '購入リクエスト', (
    <Page><h1 class="pt">購入リクエスト</h1><p class="hrow"><a href="/admin">← 管理機能</a><a href="/admin/register">本の登録</a></p>
      <p class="muted">ISBN・雑誌の番号があるリクエストは、本を登録すると自動で「入荷」になります。返事は本人の画面に表示されます。</p>
      <nav class="sortbar" aria-label="状態">{FILTERS.map(([v, l]) => <a href={`/admin/requests?s=${v}`} aria-current={f[0] === v ? 'true' : undefined}>{l}</a>)}</nav>
      {rows.length === 0 && <p class="sans muted">該当するリクエストはありません。</p>}
      {rows.map((r) => <div class="box sans reqcard">
        <p class="reqtitle"><strong>{r.title}</strong></p>
        <p class="muted">{[r.authors, r.isbn13 ?? r.jan].filter(Boolean).join(' / ')}</p>
        <p>価格: {r.price ? `${r.price.toLocaleString('ja-JP')}円(本体)` : '不明'}</p>
        <p class="muted">{r.display_name || '利用者'}さん・{fmtDate(r.created_at)}</p>
        {r.memo && <p>{r.memo}</p>}
        <form method="post" action={`/admin/requests/${r.id}`} class="reqform"><Csrf token={csrf} /><input type="hidden" name="back" value={f[0]} />
          <select name="status" aria-label="状態">{Object.entries(REQUEST_STATUS).map(([v, l]) => <option value={v} selected={r.status === v}>{l}</option>)}</select>
          <input type="text" name="reply" value={r.reply} maxlength={200} placeholder="返事(任意)" aria-label="返事" />
          <button class="primary small" type="submit">保存</button></form>
      </div>)}
    </Page>));
});
requests.post('/admin/requests/:id', requireAdmin, async (c) => {
  const id = c.req.param('id'), f = await c.req.parseBody(), db = c.env.DB;
  const back = '/admin/requests?s=' + (FILTERS.find((x) => x[0] === f.back)?.[0] ?? 'open');
  const status = String(f.status ?? '') as RequestStatus;
  if (!Object.hasOwn(REQUEST_STATUS, status)) return flashRedirect(c, back, undefined, '状態が正しくありません');
  const cur = await db.prepare('SELECT status,title FROM purchase_requests WHERE id=?').bind(id).first<{ status: string; title: string }>();
  if (!cur) return flashRedirect(c, back, undefined, 'リクエストが見つかりません');
  try { await db.prepare("UPDATE purchase_requests SET status=?, reply=?, updated_at=datetime('now') WHERE id=?").bind(status, String(f.reply ?? '').trim().slice(0, 200), id).run(); }
  catch { return flashRedirect(c, back, undefined, '同じ本の受付中のリクエストが別にあります'); }
  await audit(db, c.get('user'), 'request_update', id, { status });
  if (status === 'arrived' && cur.status !== 'arrived') { await notifyArrived(c.env, [id]); }
  return flashRedirect(c, back, `「${cur.title}」を「${REQUEST_STATUS[status]}」にしました`);
});

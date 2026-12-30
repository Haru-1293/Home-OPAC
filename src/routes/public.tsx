import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppEnv } from '../env';
import { Layout, Page, Csrf, statusBadge } from '../views/layout';
import { enabledProviders, startOidc, finishOidc, resolveLogin, createSession, linkIdentity, AuthError, safeReturn, destroySession, SESSION_TTL_MS, STATE_TTL_MS, baseUrl, type ProviderId, type StartOpts } from '../lib/auth';
import { sha256Hex, fromB64url } from '../lib/crypto';
import { getSetting, getSettingInt, audit, likeEscape, jstDate } from '../lib/db';
import { getCoverCache } from '../lib/coverCache';
import { logoUrl, hasCustomLogo, readLogo } from '../lib/logo';
import { parseQuery, buildSearch, splitAuthors, SORTS, FIELDS } from '../lib/search';
import { PAGE_SIZE, Pager } from '../views/pager';
import { HomeView } from '../views/home';
import { NDC_LABELS, ndcPath, ndcNode, ndcChildren, normalizeNdc } from '../lib/ndc';
import { activeShelves } from '../lib/location';
import { LocationForm } from '../views/location';
import { BulkMove, PickList, loadCopies } from '../views/bulkMove';
import { SearchScan } from '../views/searchScan';
import { NdcGuide, NdcTrail } from '../views/ndc';
import { normalizeIsbn } from '../lib/isbn';
import { flashRedirect } from '../lib/flash';
import { coverCandidates, fetchCover, isAllowedCoverUrl, PLACEHOLDER_SVG } from '../lib/books';
import { formatControl, parseControl } from '../lib/control';
import { csvEscape } from '../lib/csv';
import { shelfName } from '../lib/circulation';

export const pub = new Hono<AppEnv>();
const L = (c: any, title: string, active: any, children: any, scripts?: string[]) =>
  c.html(<Layout title={title} user={c.get('user')} csrf={c.get('csrf')} active={active} appName={c.env.APP_NAME} scripts={scripts} {...c.get('flash')}>{children}</Layout>);

// ---------- 検索 ----------
const SEARCH_SELECT = `SELECT m.id,m.title,m.authors,m.publisher,m.pub_date,m.isbn13,m.series,
  (SELECT COUNT(*) FROM items i WHERE i.manifestation_id=m.id AND i.status<>'withdrawn') total,
  (SELECT COUNT(*) FROM items i WHERE i.manifestation_id=m.id AND i.status='available') avail FROM manifestations m`;

pub.get('/catalog', async (c) => {
  const url = new URL(c.req.url), q = parseQuery(url);
  const { where, binds, order } = buildSearch(q);
  const cnt = await c.env.DB.prepare(`SELECT COUNT(*) n FROM manifestations m WHERE ${where}`).bind(...binds).first<{ n: number }>();
  const total = cnt?.n ?? 0;
  const rows = (await c.env.DB.prepare(`${SEARCH_SELECT} WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...binds, PAGE_SIZE, (q.page - 1) * PAGE_SIZE).all<any>()).results;
  const qs = (p: number) => { const u = new URL(url); u.searchParams.set('page', String(p)); return '/catalog?' + u.searchParams.toString(); };
  const exportUrl = (() => { const u = new URL(url); u.searchParams.delete('page'); return '/catalog/export.tsv?' + u.searchParams.toString(); })();
  const hasAdv = q.ndc || q.title || q.author || q.publisher || q.isbn || q.avail || q.op === 'or' || url.searchParams.get('adv') === '1';
  // 管理者には冊子ごとのチェックボックスを出し、場所をまとめて変えられるようにする
  const admin = c.get('user')?.role === 'admin' && rows.length > 0;
  const copies = admin ? await loadCopies(c.env.DB, rows.map((r) => r.id)) : [];
  const shelves = admin ? await activeShelves(c.env.DB) : [];
  const sortUrl = (v: string) => { const u = new URL(url); u.searchParams.delete('page'); u.searchParams.set('sort', v); return '/catalog?' + u.searchParams.toString(); };
  return L(c, '蔵書検索', 'catalog', (
    <Page>
      <h1 class="pt">蔵書検索</h1>
      <form method="get" action="/catalog" class="sans">
        <div class="ftabs" role="radiogroup" aria-label="検索する項目">
          {FIELDS.map(([v, l]) => <label><input type="radio" name="f" value={v} checked={q.f === v} /><span>{l}</span></label>)}
        </div>
        <input type="hidden" name="sort" value={q.sort} />
        <div class="input-group input-group-lg"><input class="form-control" type="search" name="q" value={q.q} aria-label="蔵書検索" placeholder="書名・著者・ISBN" /><button class="btn btn-primary px-4" type="submit">検索</button></div>
        <SearchScan />
        <details open={!!hasAdv} style="margin-top:14px"><summary>詳細検索</summary>
          <div class="adv">
            <label class="f">書名<input type="text" name="title" value={q.title} /></label>
            <label class="f">著者<input type="text" name="author" value={q.author} /></label>
            <label class="f">出版社<input type="text" name="publisher" value={q.publisher} /></label>
            <label class="f">ISBN<input type="text" name="isbn" value={q.isbn} /></label>
            <label class="f">分類(NDC)<input type="text" name="ndc" value={q.ndc} inputmode="decimal" placeholder="913.6" /></label>
            <label class="f">条件の結合<select name="op"><option value="and" selected={q.op === 'and'}>すべて含む(AND)</option><option value="or" selected={q.op === 'or'}>いずれか含む(OR)</option></select></label>
            <label class="f" style="grid-auto-flow:column;justify-content:start;align-items:center"><input type="checkbox" name="avail" value="1" checked={q.avail} style="width:auto" />貸出可能なものだけ</label>
          </div>
          <NdcGuide search />
        </details>
      </form>
      {(q.ndc || (q.f === 'ndc' && normalizeNdc(q.q))) ? <p class="meta" style="margin:16px 0 0">分類: <NdcTrail code={q.ndc || q.q} /></p> : null}
      <p class="meta" style="margin-top:20px">{total}件 {total > 0 && <a href={exportUrl} style="text-decoration:underline;margin-left:10px">TSVでエクスポート</a>}</p>
      {total > 1 && (<nav class="sortbar" aria-label="並べ替え">{SORTS.map(([v, l]) => <a href={sortUrl(v)} aria-current={q.sort === v ? 'true' : undefined}>{l}</a>)}</nav>)}
      {rows.length === 0 && <p class="sans muted">該当する資料がありません。{c.get('user') && <> <a href="/my-library#requests">購入をリクエストする</a></>}</p>}
      {(() => {
        const list = rows.map((r) => (
          <div class="result">
            <a href={`/books/${r.id}`}><img class="cover" src={`/cover/${r.id}`} alt="" loading="lazy" width="84" height="120" /></a>
            <div><h3><a href={`/books/${r.id}`}>{r.title}</a></h3>
              <div class="meta">{r.authors}{r.publisher ? ` / ${r.publisher}` : ''}{r.pub_date ? ` / ${r.pub_date}` : ''}</div>
              <div class="meta">{r.isbn13 && <>ISBN {r.isbn13}</>}{r.series ? ` ・ シリーズ: ${r.series}` : ''}</div>
              {admin && <PickList copies={copies.filter((x) => x.mid === r.id)} />}</div>
            <div class="sans" style="text-align:right">{r.avail > 0 ? <span class="badge">貸出可能 {r.avail}/{r.total}</span> : <span class="badge loan">貸出中 0/{r.total}</span>}</div>
          </div>));
        if (!admin) return list;
        return <BulkMove csrf={c.get('csrf')} back={url.pathname + url.search} shelves={shelves}>{list}</BulkMove>;
      })()}
      <Pager page={q.page} total={total} href={qs} />
    </Page>), ['/ndcguide.js', '/scanner.js', '/searchscan.js', ...(admin ? ['/bulkmove.js'] : [])]);
});

/** 分類の階層ガイド用(public/ndcguide.js が読む) */
pub.get('/catalog/ndc.json', async (c) => {
  const at = normalizeNdc(c.req.query('at') || '');
  const held = (await c.env.DB.prepare("SELECT m.ndc FROM manifestations m WHERE m.ndc<>'' AND EXISTS (SELECT 1 FROM items i WHERE i.manifestation_id=m.id AND i.status<>'withdrawn')").all<{ ndc: string }>()).results.map((r) => r.ndc);
  return c.json({ path: ndcPath(at), current: at ? ndcNode(at) : null, children: ndcChildren(at, held) });
});

pub.get('/catalog/export.tsv', async (c) => {
  const q = parseQuery(new URL(c.req.url)); const { where, binds, order } = buildSearch(q);
  const rows = (await c.env.DB.prepare(`${SEARCH_SELECT} WHERE ${where} ORDER BY ${order} LIMIT 1000`).bind(...binds).all<any>()).results;
  // 表計算ソフトが数式として実行しないよう、= + - @ で始まる値は ' を付ける
  const esc = (v: unknown) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').replace(/^(?=[=+\-@])/, "'");
  const tsv = ['ISBN\t書名\t著者\t出版社\t出版日\t所蔵数\t貸出可能数', ...rows.map((r) => [r.isbn13, r.title, r.authors, r.publisher, r.pub_date, r.total, r.avail].map(esc).join('\t'))].join('\n');
  return new Response('\ufeff' + tsv + '\n', { headers: { 'content-type': 'text/tab-separated-values; charset=utf-8', 'content-disposition': 'attachment; filename="catalog.tsv"' } });
});

// ---------- 書籍詳細 ----------
pub.get('/books/:id', async (c) => {
  const id = c.req.param('id'), user = c.get('user');
  const m = await c.env.DB.prepare('SELECT * FROM manifestations WHERE id=?').bind(id).first<any>();
  if (!m) return c.html(<Layout title="見つかりません" user={user} csrf={c.get('csrf')}><Page><h1 class="pt">資料が見つかりません</h1></Page></Layout>, 404);
  const items = (await c.env.DB.prepare(`SELECT i.id,i.control_number,i.status,i.tier,i.call_number,s.kind sk,s.number sn,
      (SELECT due_date FROM loans l WHERE l.item_id=i.id AND l.returned_at IS NULL) due,
      (SELECT user_id FROM loans l WHERE l.item_id=i.id AND l.returned_at IS NULL) borrower FROM items i LEFT JOIN shelves s ON s.id=i.shelf_id
      WHERE i.manifestation_id=? AND i.status<>'withdrawn' ORDER BY i.control_number`).bind(id).all<any>()).results;
  const rq = await c.env.DB.prepare("SELECT COUNT(*) n FROM reservations WHERE manifestation_id=? AND status IN ('waiting','ready')").bind(id).first<{ n: number }>();
  const mine = user ? await c.env.DB.prepare("SELECT id,status FROM reservations WHERE manifestation_id=? AND user_id=? AND status IN ('waiting','ready')").bind(id, user.id).first<{ id: string; status: string }>() : null;
  const shelves = user?.role === 'admin' ? await activeShelves(c.env.DB) : [];
  const availN = items.filter((i) => i.status === 'available').length;
  const row = (k: string, v: any) => v ? <tr><th scope="row">{k}</th><td>{v}</td></tr> : null;
  if (items.length === 0) return c.html(<Layout title="見つかりません" user={user} csrf={c.get('csrf')}><Page><h1 class="pt">この資料は所蔵されていません</h1></Page></Layout>, 404);
  return L(c, m.title, 'catalog', (
    <Page>
      <p class="sans"><a href="/catalog" style="text-decoration:underline">← 蔵書検索</a></p>
      <div class="detail">
        <img class="cover" src={`/cover/${m.id}`} alt={`${m.title}の書影`} />
        <div>
          <h1 class="pt" style="margin-top:0">{m.title}{m.subtitle ? <small class="muted"> — {m.subtitle}</small> : null}</h1>
          {user?.role === 'admin' && <div class="hrow sans noprint">{m.isbn13 && <form method="post" action={`/admin/books/${m.id}/refetch`}><Csrf token={c.get('csrf')} /><button class="secondary small" type="submit">書誌情報を再取得</button></form>}<a class="secondary small" href={`/admin/books/${m.id}`}>書誌を編集</a></div>}
          <table class="t"><tbody>
            {row('著者', m.authors ? splitAuthors(m.authors).map((a, i) => <>{i > 0 && '、'}<a href={`/catalog?f=author&q=${encodeURIComponent(a.term)}`}>{a.label}</a></>) : null)}{row('出版社', m.publisher ? <a href={`/catalog?f=publisher&q=${encodeURIComponent(m.publisher)}`}>{m.publisher}</a> : null)}{row('出版日', m.pub_date)}{row('ISBN', m.isbn13)}{row('雑誌JAN', m.jan)}{row('シリーズ', m.series)}{row('分類(NDC)', m.ndc ? (ndcPath(m.ndc).length ? <NdcTrail code={m.ndc} /> : m.ndc) : null)}{row('件名', m.subjects)}
          </tbody></table>
        </div>
      </div>
      {m.description && <><h2 class="section-title">内容紹介</h2><p class="sans desc">{m.description}</p></>}
      <h2 class="section-title">所蔵と所在</h2>
      <div class="tablewrap"><table class="t holdings"><thead><tr><th>管理番号</th><th>所蔵場所</th><th>状態</th><th>返却予定</th></tr></thead><tbody>
        {items.map((i) => {
          const sn = shelfName(i.sk, i.sn);
          return <tr><td>{formatControl(i.control_number)}{user?.role === 'admin' && <> <a class="muted" href={`/admin/items/${formatControl(i.control_number)}`} style="text-decoration:underline">管理</a></>}</td>
            <td class="loc">{sn && i.tier ? `${sn}・${i.tier}段` : sn ? sn : '所蔵場所未登録'}{i.call_number ? <span class="muted"> / 請求記号 {i.call_number}</span> : null}
              {user?.role === 'admin' && <LocationForm control={i.control_number} shelves={shelves} csrf={c.get('csrf')} from="book" />}</td>
            <td>{statusBadge(i.status)}{sn && i.tier ? <span class="muted">（{i.status === 'available' ? '貸出可能' : '貸出中'}）</span> : null}
              {user?.role === 'admin' && i.status === 'available' && <form class="lend" method="post" action={`/admin/items/${i.control_number}/borrow`}><Csrf token={c.get('csrf')} /><button class="primary small" type="submit">借りる</button></form>}
              {user?.role === 'admin' && i.borrower === user.id && <form class="lend" method="post" action={`/admin/items/${i.control_number}/return`}><span class="muted">あなたが借りています</span> <Csrf token={c.get('csrf')} /><button class="secondary small" type="submit">返却する</button></form>}</td><td>{i.due ?? ''}</td></tr>;
        })}</tbody></table></div>
      <div class="box sans" style="margin-top:18px">
        <strong>予約</strong>　<span class="muted">予約待ち {rq?.n ?? 0}件</span>
        <div style="margin-top:10px">
          {!user ? <a class="primary" href={`/login?return=${encodeURIComponent('/books/' + m.id)}`}>ログインして予約する</a>
            : mine ? <form method="post" action={`/my-library/reservations/${mine.id}/cancel`}><Csrf token={c.get('csrf')} /><span class="badge">{mine.status === 'ready' ? '受取可能です' : '予約中'}</span> <button class="secondary small" type="submit">予約を取り消す</button></form>
            : availN > 0 ? <span class="muted">貸出可能な所蔵があります。{user.role === 'admin' ? '上の「借りる」から借りられます。' : '図書室でお借りください。'}</span>
            : <form method="post" action={`/my-library/reserve/${m.id}`}><Csrf token={c.get('csrf')} /><button class="primary" type="submit">予約する</button></form>}
        </div>
      </div>
    </Page>));
});

// ---------- 書影プロキシ(パススルー+キャッシュ) ----------
pub.get('/cover/:id', async (c) => {
  const id = c.req.param('id');
  const ttl = (await getCoverCache(c.env.DB)).seconds;
  const cache = (caches as any).default as Cache; const key = new Request(new URL('/cover-cache/' + id, c.req.url).toString());
  // 設定した期間内のキャッシュだけを使う(期間を短くした場合もすぐ効くように、保存した時刻で判定する)
  const hit = await cache.match(key), age = hit ? Math.floor((Date.now() - Number(hit.headers.get('x-cached-at') || 0)) / 1000) : ttl;
  if (hit && age < ttl) return new Response(hit.body, { headers: { 'content-type': hit.headers.get('content-type') || 'image/jpeg', 'cache-control': `public, max-age=${ttl - age}` } });
  const m = await c.env.DB.prepare('SELECT isbn13,cover_url,cover_failed_urls FROM manifestations WHERE id=?').bind(id).first<{ isbn13: string | null; cover_url: string | null; cover_failed_urls: string }>();
  const placeholder = async () => {
    const ph = await getSetting(c.env.DB, 'placeholder_cover_data', '');
    const [type, data] = ph.split(';');
    if (type && data && /^image\/(png|jpeg|webp)$/.test(type)) return new Response(fromB64url(data), { headers: { 'content-type': type, 'cache-control': `public, max-age=${Math.min(300, ttl)}` } });
    return new Response(PLACEHOLDER_SVG, { headers: { 'content-type': 'image/svg+xml', 'cache-control': `public, max-age=${Math.min(300, ttl)}` } });
  };
  if (!m) return placeholder();
  const failed: string[] = JSON.parse(m.cover_failed_urls || '[]');
  let transient = false;
  for (const u of coverCandidates(m.isbn13, m.cover_url)) {
    if (failed.includes(u)) continue;
    const r = await fetchCover(u);
    if (r.ok) {
      if (u !== m.cover_url) await c.env.DB.prepare('UPDATE manifestations SET cover_url=? WHERE id=?').bind(u, id).run();
      const headers = { 'content-type': r.type, 'cache-control': `public, max-age=${ttl}` };
      c.executionCtx.waitUntil(cache.put(key, new Response(r.body, { headers: { ...headers, 'x-cached-at': String(Date.now()) } })));
      return new Response(r.body, { headers });
    }
    if (r.permanent) { failed.push(u); await c.env.DB.prepare("UPDATE manifestations SET cover_failed_urls=?, cover_url=CASE WHEN cover_url=? THEN NULL ELSE cover_url END WHERE id=?").bind(JSON.stringify(failed), u, id).run(); }
    else transient = true; // 一時障害は失敗として記録せず、キャッシュもしない
  }
  const res = await placeholder();
  if (transient) res.headers.set('cache-control', 'no-store');
  return res;
});

// ---------- サイトロゴ ----------
pub.get('/logo', async (c) => {
  const png = await readLogo(c.env.DB);
  if (!png) return c.redirect('/icons/icon.svg');
  // URLの ?v= が版ごとに変わるので長く保存してよい
  return new Response(png, { headers: { 'content-type': 'image/png', 'cache-control': c.req.query('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=300' } });
});

// ---------- ホーム画面への追加 ----------
pub.get('/manifest.webmanifest', (c) => {
  const name = c.env.APP_NAME || '私の図書室';
  const icon = (file: string, size: number, purpose: string) => ({ src: `/icons/${file}`, sizes: `${size}x${size}`, type: 'image/png', purpose });
  const icons = hasCustomLogo() ? [{ src: logoUrl(), sizes: '512x512', type: 'image/png', purpose: 'any' }]
    : [icon('icon-192.png', 192, 'any'), icon('icon-512.png', 512, 'any'), icon('icon-512.png', 512, 'maskable')];
  return new Response(JSON.stringify({ name, short_name: name, lang: 'ja', start_url: '/', scope: '/', display: 'standalone', background_color: '#f5f6f8', theme_color: '#1f4e79',
    icons }),
    { headers: { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
});

// ---------- QR遷移 ----------
pub.get('/i/:code', async (c) => {
  const n = parseControl(c.req.param('code'));
  if (!n) return c.redirect('/catalog');
  const u = c.get('user');
  if (u?.role === 'admin') return c.redirect('/admin/items/' + formatControl(n));
  const it = await c.env.DB.prepare('SELECT manifestation_id FROM items WHERE control_number=?').bind(n).first<{ manifestation_id: string | null }>();
  return c.redirect(it?.manifestation_id ? '/books/' + it.manifestation_id : '/catalog');
});

// ---------- ログイン ----------
pub.get('/login', async (c) => {
  if (c.get('user')) return c.redirect(safeReturn(c.req.query('return')));
  const invite = (c.req.query('invite') || '').slice(0, 64), ret = safeReturn(c.req.query('return'));
  const provs = enabledProviders(c.env); const mode = await getSetting(c.env.DB, 'registration_mode', 'invite');
  return L(c, 'ログイン', '', (
    <Page narrow>
      <h1 class="pt">ログイン</h1>
      <p class="sans muted">一般利用者・管理者の入口は共通です。Google または Microsoft のアカウントで認証します(独自パスワードはありません)。</p>
      <form method="get" action="/login" class="stack sans" id="loginForm">
        <input type="hidden" name="return" value={ret} />
        <label class="f">招待コード(初めてご利用の方{mode === 'invite' ? '・必須' : '・お持ちの場合'})<input type="text" name="invite" value={invite} autocomplete="off" /></label>
      </form>
      <div class="hrow sans" style="margin-top:18px">
        {provs.length === 0 && <p class="flash err">ログイン方法が未設定です(管理者はGOOGLE_CLIENT_ID等のシークレットを設定してください)。</p>}
        {provs.map((p) => <a class="primary" data-provider={p.id} href={`/auth/start/${p.id}?return=${encodeURIComponent(ret)}${invite ? '&invite=' + encodeURIComponent(invite) : ''}`}>{p.label}でログイン</a>)}
      </div>
      <div class="hrow sans" style="margin-top:14px"><button type="button" class="secondary" id="pkLogin" data-return={ret} hidden>パスキーでログイン</button><span id="pkMsg" class="muted" role="status"></span></div>
      <p class="notice">登録方式: {mode === 'invite' ? '招待制(招待コードが必要です)' : mode === 'approval' ? '管理者承認制(登録後、管理者の承認が必要です)' : '公開登録'}</p>
    </Page>), ['/login.js', '/passkey.js']);
});
const stateCookie = (state: string) => 'oa_' + state.slice(0, 16);
pub.get('/auth/start/:provider', async (c) => {
  const p = c.req.param('provider') as ProviderId;
  if (p !== 'google' && p !== 'microsoft') return c.text('not found', 404);
  // コールバックは PUBLIC_BASE_URL 側に戻るので、下の state クッキーも同じホストで発行する
  const here = new URL(c.req.url), base = baseUrl(c.env, c.req.url);
  if (here.origin !== new URL(base).origin) return c.redirect(base + here.pathname + here.search);
  try {
    let opts: StartOpts;
    if (c.req.query('purpose') === 'link') {
      const u = c.get('user'); if (!u) return c.redirect('/login');
      // 他サイトからの誘導では連携を始めない(CSRFトークンはURLに載せない)
      if (!['same-origin', 'none', undefined].includes(c.req.header('sec-fetch-site'))) return c.text('不正なリクエスト', 403);
      opts = { purpose: 'link', userId: u.id, returnTo: '/my-library#settings' };
    } else {
      const adminToken = c.req.query('admin_token');
      opts = adminToken
        ? { purpose: 'admin_invite', adminTokenHash: await sha256Hex(adminToken), returnTo: '/admin' }
        : { purpose: 'login', inviteCode: c.req.query('invite') || undefined, returnTo: c.req.query('return') };
    }
    const { url, state, sealed } = await startOidc(c.env, c.req.url, p, opts);
    // state を開始したブラウザに紐づける(他人の認証結果を開かされてログインする「ログインCSRF」を防ぐ)
    setCookie(c, stateCookie(state), sealed, { httpOnly: true, secure: here.protocol === 'https:', sameSite: 'Lax', path: '/auth', maxAge: STATE_TTL_MS / 1000 });
    return c.redirect(url);
  } catch (e) { return flashRedirect(c, '/login', undefined, e instanceof Error ? e.message : '認証を開始できません'); }
});
pub.get('/auth/callback', async (c) => {
  const code = c.req.query('code'), state = c.req.query('state');
  if (c.req.query('error') || !code || !state) return flashRedirect(c, '/login', undefined, '認証が完了しませんでした');
  const sealed = getCookie(c, stateCookie(state));
  if (!sealed) return flashRedirect(c, '/login', undefined, 'このブラウザで開始した認証ではないか、有効期限が切れています。ログインからやり直してください');
  deleteCookie(c, stateCookie(state), { path: '/auth' });
  try {
    const r = await finishOidc(c.env, c.req.url, code, state, sealed);
    if (r.purpose === 'link') {
      const u = c.get('user'); if (!u || u.id !== r.userId) throw new AuthError('セッションが一致しません。もう一度お試しください');
      await linkIdentity(c.env.DB, u.id, r.claims); return flashRedirect(c, '/my-library#settings', 'アカウントを連携しました');
    }
    const userId = await resolveLogin(c.env, r);
    const { sid } = await createSession(c.env.DB, userId, c.req.header('user-agent') ?? null);
    setCookie(c, 'sid', sid, { httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', path: '/', maxAge: SESSION_TTL_MS / 1000 });
    await audit(c.env.DB, userId, 'login', r.claims.provider);
    return c.redirect(r.returnTo);
  } catch (e) {
    const msg = e instanceof AuthError ? e.message : '認証に失敗しました。時間をおいてお試しください';
    if (!(e instanceof AuthError)) console.error('oidc callback', e);
    return flashRedirect(c, '/login', undefined, msg);
  }
});
pub.post('/logout', async (c) => {
  const h = c.get('sessionHash'); if (h) await destroySession(c.env.DB, h);
  deleteCookie(c, 'sid', { path: '/' }); return c.redirect('/');
});

// ---------- 管理者招待URLの入口(閲覧のみでは昇格しない) ----------
pub.get('/invite/admin', async (c) => {
  const token = (c.req.query('token') || '').slice(0, 100);
  const inv = token ? await c.env.DB.prepare("SELECT email,status,expires_at FROM admin_invites WHERE token_hash=?").bind(await sha256Hex(token)).first<{ email: string; status: string; expires_at: string }>() : null;
  const valid = !!inv && inv.status === 'pending' && inv.expires_at > new Date().toISOString().slice(0, 19).replace('T', ' ');
  const provs = enabledProviders(c.env);
  return L(c, '管理者招待', '', (
    <Page narrow><h1 class="pt">管理者への招待</h1>
      {valid ? (<>
        <p class="sans">招待先のメールアドレスに紐づく Google / Microsoft アカウントで認証してください。このページを開いただけでは権限は付与されません。</p>
        <p class="sans muted">招待は1回限り有効です。メールアドレスが検証済みで、招待先と一致する場合のみ管理者になります。</p>
        <div class="hrow sans">{provs.map((p) => <a class="primary" href={`/auth/start/${p.id}?admin_token=${encodeURIComponent(token)}`}>{p.label}で認証して承諾</a>)}</div>
      </>) : <p class="flash err">この招待URLは無効、使用済み、または期限切れです。招待した管理者に再送を依頼してください。</p>}
    </Page>));
});

// ---------- トップ ----------
pub.get('/', async (c) => {
  const user = c.get('user'), db = c.env.DB, today = jstDate();
  const HELD = "EXISTS (SELECT 1 FROM items i WHERE i.manifestation_id=m.id AND i.status<>'withdrawn')";
  const [books, classes, notices, maxLoans, loanDays, maxRenewals] = await Promise.all([
    db.prepare(`${SEARCH_SELECT} WHERE ${HELD} ORDER BY m.created_at DESC, m.id LIMIT 8`).all<any>(),
    db.prepare(`SELECT substr(m.ndc,1,1) d, COUNT(*) n FROM manifestations m WHERE ${HELD} GROUP BY d`).all<{ d: string | null; n: number }>(),
    db.prepare('SELECT tag,body,created_at FROM announcements ORDER BY created_at DESC, rowid DESC LIMIT 3').all<{ tag: string; body: string; created_at: string }>(),
    getSettingInt(db, 'max_loans', 10), getSettingInt(db, 'loan_days', 14), getSettingInt(db, 'max_renewals', 2),
  ]);
  const my = user ? await db.prepare("SELECT (SELECT COUNT(*) FROM loans WHERE user_id=? AND returned_at IS NULL) loans, (SELECT COUNT(*) FROM reservations WHERE user_id=? AND status IN ('waiting','ready')) resv, (SELECT COUNT(*) FROM reservations WHERE user_id=? AND status='ready') ready").bind(user.id, user.id, user.id).first<{ loans: number; resv: number; ready: number }>() : null;
  const overdue = user ? (await db.prepare(`SELECT i.control_number,m.title,l.due_date FROM loans l JOIN items i ON i.id=l.item_id LEFT JOIN manifestations m ON m.id=i.manifestation_id WHERE l.user_id=? AND l.returned_at IS NULL AND l.due_date<? ORDER BY l.due_date LIMIT 5`).bind(user.id, today).all<any>()).results : [];
  const total = classes.results.reduce((a, r) => a + r.n, 0);
  const count = (d: number) => classes.results.find((r) => r.d === String(d))?.n ?? 0;
  return L(c, 'ホーム', 'home', <HomeView d={{ user, news: books.results, my, overdue, notices: notices.results, ndc: NDC_LABELS.map((label, d) => ({ d, label, count: count(d) })), total, maxLoans, loanDays, maxRenewals }} />, ['/scanner.js', '/searchscan.js']);
});

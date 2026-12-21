import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppEnv } from '../env';
import { Layout, Page, Csrf, statusBadge, clip } from '../views/layout';
import { enabledProviders, startOidc, finishOidc, resolveLogin, createSession, linkIdentity, AuthError, safeReturn, destroySession, SESSION_TTL_MS, type ProviderId } from '../lib/auth';
import { sha256Hex, fromB64url } from '../lib/crypto';
import { getSetting, audit, likeEscape } from '../lib/db';
import { looksLikeIsbn, normalizeIsbn } from '../lib/isbn';
import { coverCandidates, fetchCover, isAllowedCoverUrl, PLACEHOLDER_SVG } from '../lib/books';
import { formatControl, parseControl } from '../lib/control';
import { csvEscape } from '../lib/csv';
import { shelfName } from '../lib/circulation';

export const pub = new Hono<AppEnv>();
const PAGE_SIZE = 20;
const flash = (c: any) => ({ ok: c.req.query('m')?.slice(0, 200), err: c.req.query('e')?.slice(0, 200) });
const L = (c: any, title: string, active: any, children: any, scripts?: string[]) =>
  c.html(<Layout title={title} user={c.get('user')} csrf={c.get('csrf')} active={active} appName={c.env.APP_NAME} scripts={scripts} {...flash(c)}>{children}</Layout>);

// ---------- 検索 ----------
interface Q { q: string; title: string; author: string; publisher: string; isbn: string; op: 'and' | 'or'; avail: boolean; sort: string; page: number }
export function parseQuery(url: URL): Q {
  const g = (k: string) => (url.searchParams.get(k) || '').trim().slice(0, 200);
  return { q: g('q'), title: g('title'), author: g('author'), publisher: g('publisher'), isbn: g('isbn'), op: g('op') === 'or' ? 'or' : 'and', avail: g('avail') === '1', sort: g('sort') || 'new', page: Math.max(1, parseInt(g('page') || '1', 10) || 1) };
}
/** 公開OPAC用の検索SQL。所蔵(除籍除く)のある書誌のみ */
export function buildSearch(q: Q): { where: string; binds: (string | number)[]; order: string } {
  const conds: string[] = ["EXISTS (SELECT 1 FROM items i WHERE i.manifestation_id=m.id AND i.status<>'withdrawn')"];
  const binds: (string | number)[] = [];
  const like = (s: string) => '%' + likeEscape(s) + '%';
  const anyOf = (cols: string[], v: string) => { for (let i = 0; i < cols.length; i++) binds.push(like(v)); return '(' + cols.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ') + ')'; };
  const groups: string[] = [];
  const terms = q.q.split(/[\s　]+/).filter(Boolean).slice(0, 8);
  if (terms.length) {
    const per = terms.map((t) => {
      const isbn = looksLikeIsbn(t) ? normalizeIsbn(t) : null;
      const c = anyOf(['m.title', 'm.title_kana', 'm.authors', 'm.publisher', 'm.series', 'm.subjects', 'm.isbn13'], t);
      if (isbn) { binds.push(isbn); return `(${c} OR m.isbn13=?)`; }
      return c;
    });
    groups.push('(' + per.join(q.op === 'or' ? ' OR ' : ' AND ') + ')');
  }
  if (q.title) groups.push(anyOf(['m.title', 'm.title_kana', 'm.subtitle'], q.title));
  if (q.author) groups.push(anyOf(['m.authors'], q.author));
  if (q.publisher) groups.push(anyOf(['m.publisher'], q.publisher));
  if (q.isbn) { const n = normalizeIsbn(q.isbn); if (n) { binds.push(n); groups.push('m.isbn13=?'); } else groups.push(anyOf(['m.isbn13'], q.isbn.replace(/[-\s]/g, ''))); }
  if (groups.length) conds.push('(' + groups.join(q.op === 'or' ? ' OR ' : ' AND ') + ')');
  if (q.avail) conds.push("EXISTS (SELECT 1 FROM items i WHERE i.manifestation_id=m.id AND i.status='available')");
  const order = ({ title: 'COALESCE(m.title_kana,m.title)', author: 'm.authors', pubdate: 'm.pub_date DESC', new: 'm.created_at DESC' } as Record<string, string>)[q.sort] ?? 'm.created_at DESC';
  return { where: conds.join(' AND '), binds, order: order + ', m.id' };
}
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
  const hasAdv = q.title || q.author || q.publisher || q.isbn || q.avail || q.op === 'or' || q.sort !== 'new';
  return L(c, '蔵書検索', 'catalog', (
    <Page>
      <span class="eyebrow">CATALOG</span><h1 class="pt">蔵書検索</h1>
      <form method="get" action="/catalog" class="sans">
        <div class="hero-search" style="min-height:60px;background:#fff;border:1px solid #bbc3b8;box-shadow:none"><input name="q" value={q.q} aria-label="蔵書検索" placeholder="書名・著者・ISBN" style="font-size:16px" /><button type="submit" style="font-size:15px">検索する</button></div>
        <details open={!!hasAdv} style="margin-top:14px"><summary>詳細検索</summary>
          <div class="adv">
            <label class="f">書名<input type="text" name="title" value={q.title} /></label>
            <label class="f">著者<input type="text" name="author" value={q.author} /></label>
            <label class="f">出版社<input type="text" name="publisher" value={q.publisher} /></label>
            <label class="f">ISBN<input type="text" name="isbn" value={q.isbn} /></label>
            <label class="f">条件の結合<select name="op"><option value="and" selected={q.op === 'and'}>すべて含む(AND)</option><option value="or" selected={q.op === 'or'}>いずれか含む(OR)</option></select></label>
            <label class="f">並べ替え<select name="sort">{[['new', '新着順'], ['title', '書名順'], ['author', '著者順'], ['pubdate', '出版日(新しい順)']].map(([v, l]) => <option value={v} selected={q.sort === v}>{l}</option>)}</select></label>
            <label class="f" style="grid-auto-flow:column;justify-content:start;align-items:center"><input type="checkbox" name="avail" value="1" checked={q.avail} style="width:auto" />貸出可能なものだけ</label>
          </div>
        </details>
      </form>
      <p class="meta" style="margin-top:20px">{total}件 {total > 0 && <a href={exportUrl} style="text-decoration:underline;margin-left:10px">TSVでエクスポート</a>}</p>
      {rows.length === 0 && <p class="sans muted">該当する資料がありません。</p>}
      {rows.map((r) => (
        <div class="result">
          <a href={`/books/${r.id}`}><img class="cover" src={`/cover/${r.id}`} alt="" loading="lazy" width="84" height="120" /></a>
          <div><h3><a href={`/books/${r.id}`}>{r.title}</a></h3>
            <div class="meta">{r.authors}{r.publisher ? ` / ${r.publisher}` : ''}{r.pub_date ? ` / ${r.pub_date}` : ''}</div>
            <div class="meta">{r.isbn13 && <>ISBN {r.isbn13}</>}{r.series ? ` ・ シリーズ: ${r.series}` : ''}</div></div>
          <div class="sans" style="text-align:right">{r.avail > 0 ? <span class="badge">貸出可能 {r.avail}/{r.total}</span> : <span class="badge loan">貸出中 0/{r.total}</span>}</div>
        </div>))}
      {total > PAGE_SIZE && (<div class="pager">
        {q.page > 1 && <a class="secondary" href={qs(q.page - 1)}>前へ</a>}<span>{q.page} / {Math.ceil(total / PAGE_SIZE)}</span>
        {q.page * PAGE_SIZE < total && <a class="secondary" href={qs(q.page + 1)}>次へ</a>}</div>)}
    </Page>));
});

pub.get('/catalog/export.tsv', async (c) => {
  const q = parseQuery(new URL(c.req.url)); const { where, binds, order } = buildSearch(q);
  const rows = (await c.env.DB.prepare(`${SEARCH_SELECT} WHERE ${where} ORDER BY ${order} LIMIT 1000`).bind(...binds).all<any>()).results;
  const esc = (v: unknown) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
  const tsv = ['ISBN\t書名\t著者\t出版社\t出版日\t所蔵数\t貸出可能数', ...rows.map((r) => [r.isbn13, r.title, r.authors, r.publisher, r.pub_date, r.total, r.avail].map(esc).join('\t'))].join('\n');
  return new Response('\ufeff' + tsv + '\n', { headers: { 'content-type': 'text/tab-separated-values; charset=utf-8', 'content-disposition': 'attachment; filename="catalog.tsv"' } });
});

// ---------- 書籍詳細 ----------
pub.get('/books/:id', async (c) => {
  const id = c.req.param('id'), user = c.get('user');
  const m = await c.env.DB.prepare('SELECT * FROM manifestations WHERE id=?').bind(id).first<any>();
  if (!m) return c.html(<Layout title="見つかりません" user={user} csrf={c.get('csrf')}><Page><h1 class="pt">資料が見つかりません</h1></Page></Layout>, 404);
  const items = (await c.env.DB.prepare(`SELECT i.id,i.control_number,i.status,i.tier,i.call_number,s.kind sk,s.number sn,
      (SELECT due_date FROM loans l WHERE l.item_id=i.id AND l.returned_at IS NULL) due FROM items i LEFT JOIN shelves s ON s.id=i.shelf_id
      WHERE i.manifestation_id=? AND i.status<>'withdrawn' ORDER BY i.control_number`).bind(id).all<any>()).results;
  const rq = await c.env.DB.prepare("SELECT COUNT(*) n FROM reservations WHERE manifestation_id=? AND status IN ('waiting','ready')").bind(id).first<{ n: number }>();
  const mine = user ? await c.env.DB.prepare("SELECT id,status FROM reservations WHERE manifestation_id=? AND user_id=? AND status IN ('waiting','ready')").bind(id, user.id).first<{ id: string; status: string }>() : null;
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
          <table class="t"><tbody>
            {row('著者', m.authors)}{row('出版社', m.publisher)}{row('出版日', m.pub_date)}{row('ISBN', m.isbn13)}{row('シリーズ', m.series)}{row('分類(NDC)', m.ndc)}{row('件名', m.subjects)}{row('内容', clip(m.description, 400))}
          </tbody></table>
        </div>
      </div>
      <h2 class="section-title">所蔵と所在</h2>
      <div class="tablewrap"><table class="t"><thead><tr><th>管理番号</th><th>所蔵場所</th><th>状態</th><th>返却予定</th></tr></thead><tbody>
        {items.map((i) => {
          const sn = shelfName(i.sk, i.sn);
          return <tr><td>{formatControl(i.control_number)}{user?.role === 'admin' && <> <a class="muted" href={`/admin/items/${formatControl(i.control_number)}`} style="text-decoration:underline">管理</a></>}</td>
            <td class="loc">{sn && i.tier ? `${sn}・${i.tier}段` : sn ? sn : '所蔵場所未登録'}{i.call_number ? <span class="muted"> / 請求記号 {i.call_number}</span> : null}</td>
            <td>{statusBadge(i.status)}{sn && i.tier ? <span class="muted">（{i.status === 'available' ? '貸出可能' : '貸出中'}）</span> : null}</td><td>{i.due ?? ''}</td></tr>;
        })}</tbody></table></div>
      <div class="box sans" style="margin-top:18px">
        <strong>予約</strong>　<span class="muted">予約待ち {rq?.n ?? 0}件</span>
        <div style="margin-top:10px">
          {!user ? <a class="primary" href={`/login?return=${encodeURIComponent('/books/' + m.id)}`}>ログインして予約する</a>
            : mine ? <form method="post" action={`/my-library/reservations/${mine.id}/cancel`}><Csrf token={c.get('csrf')} /><span class="badge">{mine.status === 'ready' ? '受取可能です' : '予約中'}</span> <button class="secondary small" type="submit">予約を取り消す</button></form>
            : availN > 0 ? <span class="muted">貸出可能な所蔵があります。図書室でお借りください。</span>
            : <form method="post" action={`/my-library/reserve/${m.id}`}><Csrf token={c.get('csrf')} /><button class="primary" type="submit">予約する</button></form>}
        </div>
      </div>
    </Page>));
});

// ---------- 書影プロキシ(パススルー+キャッシュ) ----------
pub.get('/cover/:id', async (c) => {
  const id = c.req.param('id');
  const m = await c.env.DB.prepare('SELECT isbn13,cover_url,cover_failed_urls FROM manifestations WHERE id=?').bind(id).first<{ isbn13: string | null; cover_url: string | null; cover_failed_urls: string }>();
  const placeholder = async () => {
    const ph = await getSetting(c.env.DB, 'placeholder_cover_data', '');
    const [type, data] = ph.split(';');
    if (type && data && /^image\/(png|jpeg|webp)$/.test(type)) return new Response(fromB64url(data), { headers: { 'content-type': type, 'cache-control': 'public, max-age=300' } });
    return new Response(PLACEHOLDER_SVG, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=300' } });
  };
  if (!m) return placeholder();
  const cache = (caches as any).default as Cache; const key = new Request(new URL('/cover-cache/' + id, c.req.url).toString());
  const hit = await cache.match(key); if (hit) return hit;
  const failed: string[] = JSON.parse(m.cover_failed_urls || '[]');
  let transient = false;
  for (const u of coverCandidates(m.isbn13, m.cover_url)) {
    if (failed.includes(u)) continue;
    const r = await fetchCover(u);
    if (r.ok) {
      if (u !== m.cover_url) await c.env.DB.prepare('UPDATE manifestations SET cover_url=? WHERE id=?').bind(u, id).run();
      const res = new Response(r.body, { headers: { 'content-type': r.type, 'cache-control': 'public, max-age=86400' } });
      c.executionCtx.waitUntil(cache.put(key, res.clone())); return res;
    }
    if (r.permanent) { failed.push(u); await c.env.DB.prepare("UPDATE manifestations SET cover_failed_urls=?, cover_url=CASE WHEN cover_url=? THEN NULL ELSE cover_url END WHERE id=?").bind(JSON.stringify(failed), u, id).run(); }
    else transient = true; // 一時障害では失敗記録せず、短時間キャッシュで再試行ループを防ぐ
  }
  void transient;
  return placeholder();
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
      <span class="eyebrow">LOGIN</span><h1 class="pt">ログイン</h1>
      <p class="sans muted">一般利用者・管理者の入口は共通です。Google または Microsoft のアカウントで認証します(独自パスワードはありません)。</p>
      <form method="get" action="/login" class="stack sans" id="loginForm">
        <input type="hidden" name="return" value={ret} />
        <label class="f">招待コード(初めてご利用の方{mode === 'invite' ? '・必須' : '・お持ちの場合'})<input type="text" name="invite" value={invite} autocomplete="off" /></label>
      </form>
      <div class="row sans" style="margin-top:18px">
        {provs.length === 0 && <p class="flash err">ログイン方法が未設定です(管理者はGOOGLE_CLIENT_ID等のシークレットを設定してください)。</p>}
        {provs.map((p) => <a class="primary" data-provider={p.id} href={`/auth/start/${p.id}?return=${encodeURIComponent(ret)}${invite ? '&invite=' + encodeURIComponent(invite) : ''}`}>{p.label}でログイン</a>)}
      </div>
      <div class="row sans" style="margin-top:14px"><button type="button" class="secondary" id="pkLogin" data-return={ret} hidden>パスキーでログイン</button><span id="pkMsg" class="muted" role="status"></span></div>
      <p class="notice">登録方式: {mode === 'invite' ? '招待制(招待コードが必要です)' : mode === 'approval' ? '管理者承認制(登録後、管理者の承認が必要です)' : '公開登録'}</p>
    </Page>), ['/login.js', '/passkey.js']);
});
pub.get('/auth/start/:provider', async (c) => {
  const p = c.req.param('provider') as ProviderId;
  if (p !== 'google' && p !== 'microsoft') return c.text('not found', 404);
  try {
    const link = c.req.query('purpose') === 'link';
    if (link) { const u = c.get('user'); if (!u) return c.redirect('/login'); if (c.req.query('_csrf') !== c.get('csrf')) return c.text('不正なリクエスト', 403);
      return c.redirect(await startOidc(c.env, c.req.url, p, { purpose: 'link', userId: u.id, returnTo: '/my-library#settings' })); }
    const adminToken = c.req.query('admin_token');
    return c.redirect(await startOidc(c.env, c.req.url, p, adminToken
      ? { purpose: 'admin_invite', adminTokenHash: await sha256Hex(adminToken), returnTo: '/admin' }
      : { purpose: 'login', inviteCode: c.req.query('invite') || undefined, returnTo: c.req.query('return') }));
  } catch (e) { return c.redirect('/login?e=' + encodeURIComponent(e instanceof Error ? e.message : '認証を開始できません')); }
});
pub.get('/auth/callback', async (c) => {
  const code = c.req.query('code'), state = c.req.query('state');
  if (c.req.query('error') || !code || !state) return c.redirect('/login?e=' + encodeURIComponent('認証が完了しませんでした'));
  try {
    const r = await finishOidc(c.env, c.req.url, code, state);
    if (r.purpose === 'link') {
      const u = c.get('user'); if (!u || u.id !== r.userId) throw new AuthError('セッションが一致しません。もう一度お試しください');
      await linkIdentity(c.env.DB, u.id, r.claims); return c.redirect('/my-library?m=' + encodeURIComponent('アカウントを連携しました') + '#settings');
    }
    const userId = await resolveLogin(c.env, r);
    const { sid } = await createSession(c.env.DB, userId, c.req.header('user-agent') ?? null);
    setCookie(c, 'sid', sid, { httpOnly: true, secure: new URL(c.req.url).protocol === 'https:', sameSite: 'Lax', path: '/', maxAge: SESSION_TTL_MS / 1000 });
    await audit(c.env.DB, userId, 'login', r.claims.provider);
    return c.redirect(r.returnTo);
  } catch (e) {
    const msg = e instanceof AuthError ? e.message : '認証に失敗しました。時間をおいてお試しください';
    if (!(e instanceof AuthError)) console.error('oidc callback', e);
    return c.redirect('/login?e=' + encodeURIComponent(msg));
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
    <Page narrow><span class="eyebrow">ADMIN INVITATION</span><h1 class="pt">管理者への招待</h1>
      {valid ? (<>
        <p class="sans">招待先のメールアドレスに紐づく Google / Microsoft アカウントで認証してください。このページを開いただけでは権限は付与されません。</p>
        <p class="sans muted">招待は1回限り有効です。メールアドレスが検証済みで、招待先と一致する場合のみ管理者になります。</p>
        <div class="row sans">{provs.map((p) => <a class="primary" href={`/auth/start/${p.id}?admin_token=${encodeURIComponent(token)}`}>{p.label}で認証して承諾</a>)}</div>
      </>) : <p class="flash err">この招待URLは無効、使用済み、または期限切れです。招待した管理者に再送を依頼してください。</p>}
    </Page>));
});

// ---------- トップ ----------
pub.get('/', async (c) => {
  const user = c.get('user');
  const news = (await c.env.DB.prepare(`${SEARCH_SELECT} WHERE EXISTS (SELECT 1 FROM items i WHERE i.manifestation_id=m.id AND i.status<>'withdrawn') ORDER BY m.created_at DESC, m.id LIMIT 6`).all<any>()).results;
  const my = user ? (await c.env.DB.prepare("SELECT (SELECT COUNT(*) FROM loans WHERE user_id=? AND returned_at IS NULL) loans, (SELECT COUNT(*) FROM reservations WHERE user_id=? AND status IN ('waiting','ready')) resv, (SELECT COUNT(*) FROM reservations WHERE user_id=? AND status='ready') ready").bind(user.id, user.id, user.id).first<any>()) : null;
  const myLoans = user ? (await c.env.DB.prepare(`SELECT i.control_number,m.title,l.due_date FROM loans l JOIN items i ON i.id=l.item_id LEFT JOIN manifestations m ON m.id=i.manifestation_id WHERE l.user_id=? AND l.returned_at IS NULL ORDER BY l.due_date LIMIT 5`).bind(user.id).all<any>()).results : [];
  const T = ({ href, t, s }: { href: string; t: string; s: string }) => <a class="tile" href={href}><strong>{t}</strong><small>{s}</small><span class="arrow">→</span></a>;
  return L(c, 'ホーム', '', (<>
    <section class="search-hero"><div class="hero-inner">
      <p class="hero-label">蔵書を探す</p><h1>本と、もう一度出会う。</h1><p class="hero-copy">書名、著者名、ISBNから。あなたの図書室にある一冊を探せます。</p>
      <form class="hero-search" method="get" action="/catalog"><input name="q" aria-label="蔵書検索" placeholder="書名・著者・ISBN" required /><button type="submit">検索する</button></form>
      <div class="hero-links"><a href="/catalog?sort=new">新しく登録した本</a><a href={user ? '/my-library#loans' : '/login'}>貸出・返却</a><a href={user ? '/my-library#wishlist' : '/login'}>気になった本</a></div>
    </div></section>
    {user ? (<div class="welcome"><div><span class="eyebrow">MY LIBRARY</span><h2>{user.role === 'admin' ? '図書室の管理と、あなたの読書' : 'おかえりなさい'}</h2>
      <p>{user.role === 'admin' ? '管理者も通常の利用者と同じように、本を借りたり予約したりできます。' : '貸出・予約状況を確認し、次に読みたい本を探せます。'}</p></div>
      <span class="role">ログイン中:{user.role === 'admin' ? '管理者' : '一般利用者'}</span></div>)
      : (<div class="welcome"><div><span class="eyebrow">WELCOME</span><h2>ご利用の方はログインしてください</h2><p>蔵書の検索はログインなしでご利用いただけます。予約・貸出状況の確認にはログインが必要です。</p></div><a class="primary sans" href="/login">ログイン</a></div>)}
    <div class="wrap">
      {user && my && (<>
        <h2 class="section-title">マイライブラリ</h2>
        <div class="grid">
          <T href="/my-library#loans" t="貸出中の本" s={`現在 ${my.loans} 冊`} /><T href="/my-library#reservations" t="予約した本" s={`予約 ${my.resv} 件(受取可能 ${my.ready} 件)`} /><T href="/my-library#card" t="貸出カード" s="貸出カードを表示" />
          <T href="/my-library#wishlist" t="気になった本" s="読みたい本を保存して管理" /><T href="/catalog" t="蔵書検索" s="書名・著者・ISBNで本を探す" /><T href="/my-library#settings" t="利用者設定" s="連携アカウントとセッション" />
        </div>
        {user.role === 'admin' && (<><h2 class="section-title">図書室の管理</h2><div class="grid">
          <T href="/admin/circulation" t="貸出・返却・延長" s="利用者カードと資料を連続読み取り" /><T href="/admin/catalog" t="書誌・所蔵管理" s="ISBN登録・CSV一括登録・除籍" /><T href="/admin/bookmarks" t="管理しおり" s="管理番号の発行・一括印刷" />
          <T href="/admin/locate" t="資料の所在確認" s="管理コードから棚・段を確認" /><T href="/admin/shelves" t="棚の追加・編集" s="棚種・棚番・段数" /><T href="/admin/invites" t="招待" s="利用者コード・管理者招待" />
          <T href="/admin/users" t="利用者管理" s="利用者情報と権限の管理" /><T href="/admin/mail" t="メール配信" s="Gmail・Microsoft・SMTPから送信" /><T href="/admin/settings" t="設定" s="貸出期間・登録方式" />
        </div></>)}
        <div class="two"><section class="box"><h2>貸出中の資料</h2><ul class="list">{myLoans.length === 0 && <li class="muted">貸出中の資料はありません。</li>}
          {myLoans.map((l) => <li><span>{l.title}<br /><span class="muted">{formatControl(l.control_number)} / 返却期限:{l.due_date}</span></span><span class={`badge ${l.due_date < new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10) ? 'bad' : 'loan'}`}>{l.due_date < new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10) ? '期限超過' : '貸出中'}</span></li>)}</ul></section>
          <section class="box"><h2>お知らせ</h2><ul class="list">{my.ready > 0 && <li>受取可能な予約が {my.ready} 件あります。</li>}<li>返却期限や予約の通知をここに表示します。</li></ul></section></div>
      </>)}
      <h2 class="section-title">新着資料</h2>
      {news.length === 0 ? <p class="sans muted">まだ資料が登録されていません。</p> : news.map((r) => (
        <div class="result"><a href={`/books/${r.id}`}><img class="cover" src={`/cover/${r.id}`} alt="" loading="lazy" width="84" height="120" /></a>
          <div><h3><a href={`/books/${r.id}`}>{r.title}</a></h3><div class="meta">{r.authors}{r.publisher ? ` / ${r.publisher}` : ''}</div></div>
          <div class="sans">{r.avail > 0 ? <span class="badge">貸出可能</span> : <span class="badge loan">貸出中</span>}</div></div>))}
    </div></>));
});

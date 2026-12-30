import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { Layout, Page, Csrf, statusBadge, fmtDate } from '../views/layout';
import { requireAdmin } from '../middleware';
import { flashRedirect } from '../lib/flash';
import { audit, jstDate } from '../lib/db';
import { Icon } from '../views/icons';
import { ADMIN_MENU } from '../views/adminMenu';
import { NdcGuide } from '../views/ndc';
import { PAGE_SIZE, Pager } from '../views/pager';
import { formatControl, parseControl, controlDigits } from '../lib/control';
import { code128Svg } from '../lib/code128';
import { qrSvg } from '../lib/qr';
import { fromNdl, lookupIsbn, lookupIsbns, LOOKUP_BATCH_MAX, type Lookup, isAllowedCoverUrl, fromOpenBDs, NDL_REFETCH_TIMEOUT_MS } from '../lib/books';
import { normalizeIsbn } from '../lib/isbn';
import { parseMagazineJan, upsertMagazineIssue } from '../lib/magazine';
import { uuid } from '../lib/crypto';
import { hasMailAccount, queueToAllUsers } from '../lib/mailQueue';
import { noticeAll } from '../lib/notices';
import { upsertManifestation, allocateControlNumbers } from '../lib/catalog';
import { activeShelves, setLocation } from '../lib/location';
import { BulkMove, PickList, loadCopies } from '../views/bulkMove';
import { SORTS, orderBy, matchAny } from '../lib/search';
import { LocationSelect, LocationForm } from '../views/location';
import { findItemByControl, shelfName } from '../lib/circulation';
import { parseCsv } from '../lib/csv';
import { removeCopy, removeBook } from '../lib/removal';
import { exportBackup, restoreBackup, RestoreError } from '../lib/backup';

export const admin = new Hono<AppEnv>();
admin.use('/admin', requireAdmin); admin.use('/admin/*', requireAdmin);

export const AL = (c: any, title: string, children: any, scripts?: string[]) =>
  c.html(<Layout title={title} user={c.get('user')} csrf={c.get('csrf')} active="admin" appName={c.env.APP_NAME} scripts={scripts} ok={c.get('flash')?.ok} err={c.get('flash')?.err}>{children}</Layout>);
export const go = (c: any, path: string, m?: string, e?: string) => flashRedirect(c, path, m, e);

admin.get('/admin', async (c) => {
  const waiting = (await c.env.DB.prepare("SELECT COUNT(*) n FROM purchase_requests WHERE status='pending'").first<{ n: number }>())?.n ?? 0;
  return AL(c, '管理機能', (
  <Page><h1 class="pt">図書室の管理</h1>{waiting > 0 && <p class="sans"><a href="/admin/requests">未対応の購入リクエストが{waiting}件あります</a></p>}<p class="muted">管理者も通常の利用者機能(<a href="/my-library">マイライブラリ</a>)を利用できます。</p>
    <div class="grid mt-3">{ADMIN_MENU.map((m) => <a class="tile" href={m.href}><Icon n={m.icon} size={24} /><strong>{m.t}</strong><small>{m.s}</small></a>)}</div></Page>));
});

// ================= お知らせ =================
const NEWS_TAGS = ['お知らせ', '開室', '利用', '新着'];
admin.get('/admin/news', async (c) => {
  const rows = (await c.env.DB.prepare('SELECT id,tag,body,created_at FROM announcements ORDER BY created_at DESC, rowid DESC LIMIT 100').all<any>()).results, csrf = c.get('csrf');
  const canMail = await hasMailAccount(c.env.DB);
  return AL(c, 'お知らせ', (
    <Page><h1 class="pt">お知らせ</h1><p><a href="/admin">← 管理機能</a></p>
      <div class="box"><h2>投稿する</h2><p class="muted">新しい順に3件がトップに表示されます。ログインしていない人にも見えるため、個人名などは書かないでください。</p>
        <form method="post" action="/admin/news" class="stack"><Csrf token={csrf} />
          <label class="f">種類<select name="tag">{NEWS_TAGS.map((t) => <option value={t}>{t}</option>)}</select></label>
          <label class="f">本文(200文字まで)<input type="text" name="body" required maxlength={200} /></label>
          <label class="checkline"><input type="checkbox" name="mail" value="1" disabled={!canMail} />利用者全員にメールでも知らせる</label>
          {!canMail && <p class="muted" style="margin:0;font-size:12px">メールで知らせるには<a href="/admin/mail">送信アカウント</a>の設定が必要です。</p>}
          <button class="primary" type="submit">投稿</button></form></div>
      <div class="tablewrap"><table class="t"><thead><tr><th>日付</th><th>種類</th><th>本文</th><th>操作</th></tr></thead><tbody>
        {rows.length === 0 && <tr><td colspan={4} class="muted">お知らせはありません。</td></tr>}
        {rows.map((r) => <tr><td>{jstDate(new Date(r.created_at.replace(' ', 'T') + 'Z'))}</td><td>{r.tag}</td><td>{r.body}</td>
          <td><form method="post" action={`/admin/news/${r.id}/delete`}><Csrf token={csrf} /><button class="danger small" type="submit">削除</button></form></td></tr>)}
      </tbody></table></div></Page>));
});
admin.post('/admin/news', async (c) => {
  const f = await c.req.parseBody(), u = c.get('user')!;
  const body = String(f.body ?? '').trim().slice(0, 200), tag = NEWS_TAGS.includes(String(f.tag)) ? String(f.tag) : NEWS_TAGS[0];
  if (!body) return go(c, '/admin/news', undefined, '本文を入力してください');
  const id = uuid();
  await c.env.DB.prepare('INSERT INTO announcements(id,tag,body) VALUES(?,?,?)').bind(id, tag, body).run();
  await audit(c.env.DB, u, 'news_add', id);
  await noticeAll(c.env.DB, { kind: 'announcement', title: tag!, body, ref: id });
  if (!f.mail || !(await hasMailAccount(c.env.DB))) return go(c, '/admin/news', '投稿しました');
  const n = await queueToAllUsers(c.env.DB, `【${c.env.APP_NAME}】${tag}: ${body.length > 30 ? body.slice(0, 30) + '…' : body}`, `${body}\n\n— ${c.env.APP_NAME}\n`, 'announcement');
  return go(c, '/admin/news', `投稿しました。${n}人へのメールを順に送ります`);
});
admin.post('/admin/news/:id/delete', async (c) => {
  const id = c.req.param('id');
  await c.env.DB.batch([c.env.DB.prepare('DELETE FROM announcements WHERE id=?').bind(id), c.env.DB.prepare('DELETE FROM notifications WHERE ref=?').bind(id)]);
  await audit(c.env.DB, c.get('user')!, 'news_delete', id); return go(c, '/admin/news', '削除しました');
});

// ================= 棚 =================
const SHELF_SELECT = `SELECT s.*, (SELECT COUNT(*) FROM items i WHERE i.shelf_id=s.id AND i.status<>'withdrawn') cnt FROM shelves s`;
function validShelf(kind: string, number: string, tiers: number): string | null {
  if (!kind || kind.length > 20) return '棚種は1〜20文字で入力してください';
  if (!/^[0-9A-Za-z\-]{1,10}$/.test(number)) return '棚番は半角英数字・ハイフンで10文字以内にしてください(先頭のゼロは保持されます)';
  if (!Number.isInteger(tiers) || tiers < 1 || tiers > 99) return '段数は1〜99の整数で入力してください';
  return null;
}
admin.get('/admin/shelves', async (c) => {
  const rows = (await c.env.DB.prepare(`${SHELF_SELECT} ORDER BY s.kind, s.number`).all<any>()).results, csrf = c.get('csrf');
  const edit = c.req.query('edit');
  return AL(c, '棚の追加・編集', (
    <Page><h1 class="pt">棚の追加・編集</h1>
      <p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a></p>
      <div class="box sans"><h2>棚を追加</h2>
        <form method="post" action="/admin/shelves/save" class="stack" style="grid-template-columns:repeat(3,1fr) auto;max-width:none;align-items:end"><Csrf token={csrf} />
          <label class="f">棚種<input type="text" name="kind" required maxlength={20} placeholder="文庫" /></label><label class="f">棚番<input type="text" name="number" required maxlength={10} placeholder="01" /></label>
          <label class="f">段数<input type="number" name="tiers" required min={1} max={99} value="5" /></label><button class="primary" type="submit">追加</button></form></div>
      <div class="tablewrap"><table class="t"><thead><tr><th>棚名</th><th>棚種</th><th>棚番</th><th>段数</th><th>所蔵冊数</th><th>状態</th><th>操作</th></tr></thead><tbody>
        {rows.length === 0 && <tr><td colspan={7} class="muted">棚が登録されていません。</td></tr>}
        {rows.map((s) => edit === s.id ? (
          <tr><td colspan={7}><form method="post" action="/admin/shelves/save" class="hrow"><Csrf token={csrf} /><input type="hidden" name="id" value={s.id} />
            <input type="text" name="kind" value={s.kind} required maxlength={20} style="width:130px" aria-label="棚種" /><input type="text" name="number" value={s.number} required maxlength={10} style="width:90px" aria-label="棚番" />
            <input type="number" name="tiers" value={s.tiers} min={1} max={99} style="width:90px" aria-label="段数" /><button class="primary small" type="submit">保存</button><a class="secondary small" href="/admin/shelves">中止</a></form></td></tr>
        ) : (
          <tr><td><strong>{s.kind}{s.number}</strong></td><td>{s.kind}</td><td>{s.number}</td><td>{s.tiers}</td><td>{s.cnt}</td><td>{s.active ? <span class="badge">使用中</span> : <span class="badge gray">無効</span>}</td>
            <td class="hrow"><a class="secondary small" href={`/admin/shelves?edit=${s.id}`}>編集</a>
              <form method="post" action={`/admin/shelves/${s.id}/toggle`}><Csrf token={csrf} /><button class="secondary small" type="submit">{s.active ? '無効化' : '有効化'}</button></form>
              {s.cnt === 0 && <form method="post" action={`/admin/shelves/${s.id}/delete`} data-confirm="この棚を削除します。よろしいですか?"><Csrf token={csrf} /><button class="danger small" type="submit">削除</button></form>}</td></tr>))}
      </tbody></table></div>
      <p class="notice">棚名(例:文庫01)は棚種と棚番から自動生成されます。棚を編集しても所蔵資料との紐付けは維持されます。資料が紐付いた棚は削除できず、無効化のみ可能です(無効な棚は所蔵場所変更の選択肢に出ません)。</p>
    </Page>), ['/app.js']);
});
admin.post('/admin/shelves/save', async (c) => {
  const f = await c.req.parseBody(), db = c.env.DB, u = c.get('user')!;
  const kind = String(f.kind ?? '').trim(), number = String(f.number ?? '').trim(), tiers = parseInt(String(f.tiers ?? ''), 10), id = String(f.id ?? '');
  const bad = validShelf(kind, number, tiers); if (bad) return go(c, '/admin/shelves' + (id ? '?edit=' + id : ''), undefined, bad);
  const dup = await db.prepare('SELECT id FROM shelves WHERE kind=? AND number=? AND id<>?').bind(kind, number, id || '').first();
  if (dup) return go(c, '/admin/shelves' + (id ? '?edit=' + id : ''), undefined, `「${kind}${number}」は既に登録されています(棚種と棚番の組み合わせは重複できません)`);
  if (id) {
    const cur = await db.prepare('SELECT tiers FROM shelves WHERE id=?').bind(id).first<{ tiers: number }>();
    if (!cur) return go(c, '/admin/shelves', undefined, '棚が見つかりません');
    if (tiers < cur.tiers) {
      const over = await db.prepare("SELECT COUNT(*) n FROM items WHERE shelf_id=? AND tier>? AND status<>'withdrawn'").bind(id, tiers).first<{ n: number }>();
      if ((over?.n ?? 0) > 0) return go(c, '/admin/shelves?edit=' + id, undefined, `${tiers + 1}段以降に資料が${over!.n}冊登録されているため段数を減らせません。先に資料を別の場所へ移動してください`);
    }
    await db.prepare('UPDATE shelves SET kind=?, number=?, tiers=? WHERE id=?').bind(kind, number, tiers, id).run();
    await audit(db, u, 'shelf_update', id, { kind, number, tiers }); return go(c, '/admin/shelves', `${kind}${number} を更新しました`);
  }
  const nid = uuid();
  try { await db.prepare('INSERT INTO shelves(id,kind,number,tiers) VALUES(?,?,?,?)').bind(nid, kind, number, tiers).run(); }
  catch { return go(c, '/admin/shelves', undefined, 'この棚は既に登録されています'); }
  await audit(db, u, 'shelf_create', nid, { kind, number, tiers }); return go(c, '/admin/shelves', `${kind}${number} を追加しました`);
});
admin.post('/admin/shelves/:id/toggle', async (c) => { await c.env.DB.prepare('UPDATE shelves SET active=1-active WHERE id=?').bind(c.req.param('id')).run(); await audit(c.env.DB, c.get('user'), 'shelf_toggle', c.req.param('id')); return go(c, '/admin/shelves', '更新しました'); });
admin.post('/admin/shelves/:id/delete', async (c) => {
  const id = c.req.param('id');
  const n = await c.env.DB.prepare('SELECT COUNT(*) n FROM items WHERE shelf_id=?').bind(id).first<{ n: number }>();
  if ((n?.n ?? 0) > 0) return go(c, '/admin/shelves', undefined, '資料が紐付いた棚は削除できません。無効化してください');
  await c.env.DB.prepare('DELETE FROM shelves WHERE id=?').bind(id).run(); await audit(c.env.DB, c.get('user'), 'shelf_delete', id); return go(c, '/admin/shelves', '削除しました');
});

// ================= 資料の所在確認 / 所蔵場所変更 (API) =================
admin.get('/admin/api/item', async (c) => {
  const n = parseControl(c.req.query('code') || '');
  if (!n) return c.json({ ok: false, error: '管理番号の形式が正しくありません' }, 400);
  const it = await findItemByControl(c.env.DB, n);
  if (!it) return c.json({ ok: false, error: `${formatControl(n)} は登録されていません` }, 404);
  const book = await c.env.DB.prepare(`SELECT i.call_number,m.id mid,m.authors,m.publisher,m.pub_date,m.ndc,m.series
    FROM items i LEFT JOIN manifestations m ON m.id=i.manifestation_id WHERE i.control_number=?`).bind(n).first<any>();
  return c.json({ ok: true, item: { ...it, ...book, control: formatControl(it.control_number) } });
});
admin.post('/admin/api/relocate', async (c) => {
  const b = await c.req.json<{ controls: string[]; location: string }>().catch(() => null);
  if (!b || !Array.isArray(b.controls) || !b.controls.length || b.controls.length > 100) return c.json({ ok: false, error: '対象が不正です(一度に100冊まで)' }, 400);
  const nums = [...new Set(b.controls.map((x) => parseControl(String(x))).filter((x): x is number => !!x))];
  const r = await setLocation(c.env.DB, nums, String(b.location ?? ''), c.get('user')!);
  return c.json(r, r.ok ? 200 : 400);
});
admin.post('/admin/items/:n/location', async (c) => {
  const n = Number(c.req.param('n')), f = await c.req.parseBody();
  const it = await findItemByControl(c.env.DB, n);
  const back = f.from === 'book' && it?.manifestation_id ? '/books/' + it.manifestation_id : '/admin/items/' + formatControl(n);
  const r = await setLocation(c.env.DB, [n], String(f.location ?? ''), c.get('user')!);
  if (!r.ok) return go(c, back, undefined, r.error);
  const one = r.results[0]!;
  return one.ok ? go(c, back, `${one.control} の所蔵場所を「${r.label}」にしました`) : go(c, back, undefined, `${one.control}: ${one.error}`);
});

/** 蔵書検索・書籍一覧で選んだ冊子の場所をまとめて変える。終わったら同じ条件の画面に戻る */
admin.post('/admin/catalog-relocate', async (c) => {
  const f = await c.req.parseBody({ all: true });
  const raw = String(f.back ?? ''), back = /^(\/admin)?\/catalog(\?|$)/.test(raw) ? raw : '/catalog';
  const nums = [...new Set([f.c ?? []].flat().map((x) => parseControl(String(x))).filter((x): x is number => !!x))];
  if (!nums.length) return go(c, back, undefined, '冊子を選んでください');
  if (nums.length > 100) return go(c, back, undefined, '一度に変更できるのは100冊までです');
  const r = await setLocation(c.env.DB, nums, String(f.location ?? ''), c.get('user')!);
  if (!r.ok) return go(c, back, undefined, r.error);
  const ng = r.results.filter((x) => !x.ok), done = r.results.length - ng.length;
  return go(c, back, done ? `${done}冊の所蔵場所を「${r.label}」にしました` : undefined, ng.length ? ng.map((x) => `${x.control}: ${x.error}`).join('、') : undefined);
});

/** 分類番号・読み・価格がない本に、openBDと国立国会図書館から後から付ける。1回の呼び出しで NDC_STEP 冊(public/ndcfill.js が繰り返し呼ぶ) */
const NDC_STEP = 5;
const NO_NDC = "isbn13 IS NOT NULL AND (COALESCE(ndc,'')='' OR authors_kana IS NULL OR price IS NULL)";
const FILL = [['ndc', 'ndc', '分類番号'], ['title_kana', 'titleKana', '書名の読み'], ['authors_kana', 'authorsKana', '著者の読み'], ['price', 'price', '価格'], ['subjects', 'subjects', '件名'], ['description', 'description', '内容']] as const;
admin.post('/admin/api/ndc-fill', async (c) => {
  const db = c.env.DB, f = await c.req.json<{ after?: string }>().catch(() => ({} as { after?: string }));
  const rows = (await db.prepare(`SELECT * FROM manifestations WHERE ${NO_NDC} AND id>? ORDER BY id LIMIT ?`).bind(String(f.after ?? ''), NDC_STEP).all<any>()).results;
  const results: { title: string; added?: string; reason?: string; error?: boolean }[] = [];
  const bd = rows.length ? await fromOpenBDs(rows.map((r) => r.isbn13)) : [];
  for (const [i, r] of rows.entries()) {
    const report: string[] = [], d = await fromNdl(r.isbn13, report);
    const got = FILL.map(([col, key, label]) => ({ col, label, v: (r[col] ?? '') === '' ? (bd[i]?.[key] || d?.[key]) : undefined })).filter((x) => x.v);
    if (got.length) {
      await db.prepare(`UPDATE manifestations SET ${got.map((x) => `${x.col}=?`).join(',')}, updated_at=datetime('now') WHERE id=?`).bind(...got.map((x) => x.v!), r.id).run();
      results.push({ title: r.title, added: got.map((x) => x.label).join('・') });
    } else results.push({ title: r.title, reason: report[0] ?? (d ? '追加できる情報がありません' : '国立国会図書館に該当する書誌がありません'), error: report.length > 0 });
  }
  const n = results.filter((x) => x.added).length;
  if (n) await audit(db, c.get('user'), 'ndc_fill', undefined, { count: n });
  return c.json({ ok: true, results, next: rows.length === NDC_STEP ? rows[rows.length - 1]!.id : null });
});

/** 管理番号の連続読み取り欄。カメラはページを開くと起動する(public/itemscan.js) */
const ScanBox = () => (
  <div class="box sans">
    <div id="camWrap" class="cam wide" hidden><video id="camVideo" playsinline muted></video><div class="frame item"></div></div>
    <p id="scanHint" class="muted" role="status" style="font-size:13px;margin:8px 0">カメラを起動しています…</p>
    <div class="hrow"><label class="f" style="flex:1;min-width:220px">管理番号(手入力・バーコードリーダー)<input id="codeIn" type="text" autocomplete="off" placeholder="B000001 または 000001(Enter)" /></label>
      <button type="button" class="secondary" id="camBtn" style="align-self:end">カメラを停止</button></div></div>);

admin.get('/admin/locate', (c) => AL(c, '所在と書誌の確認', (
  <Page><h1 class="pt">本のバーコードで所在と書誌を確認</h1><p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a></p>
    <ScanBox />
    <p class="muted" style="font-size:13px">しおりのバーコードかQRコードを続けて読み取ると、1冊ずつ下に追加されます(新しい順)。</p>
    <div id="out" aria-live="polite"></div></Page>), ['/scanner.js', '/itemscan.js', '/locate.js']));
admin.get('/admin/relocate', async (c) => {
  const shelves = await activeShelves(c.env.DB);
  return AL(c, 'まとめて所蔵場所を変更', (
    <Page><h1 class="pt">まとめて所蔵場所を変更</h1><p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a>　<a href="/admin/shelves" style="text-decoration:underline">棚の追加・編集</a></p>
      <ScanBox />
      <div class="box sans">
        <table class="t"><thead><tr><th>管理番号</th><th>書名と現在の場所</th><th></th></tr></thead><tbody id="moveList"></tbody></table>
        <div class="hrow" style="margin-top:14px"><label class="f" style="flex:1;min-width:200px">移動先<LocationSelect shelves={shelves} id="dest" /></label>
          <button class="primary" type="button" id="moveBtn" disabled style="align-self:end">まとめて変更</button><button class="secondary" type="button" id="clearBtn" disabled style="align-self:end">一覧を空にする</button></div>
      </div>
      <div id="msg" class="flash" hidden role="status"></div>
    </Page>), ['/scanner.js', '/itemscan.js', '/relocate.js']);
});

// ================= 書誌・所蔵管理 =================
// ================= 本の登録 =================
admin.get('/admin/register', async (c) => {
  const shelves = (await c.env.DB.prepare('SELECT id,kind,number,tiers FROM shelves WHERE active=1 ORDER BY kind,number').all<any>()).results;
  const csrf = c.get('csrf');
  return AL(c, '本の登録', (
    <Page><h1 class="pt">本の登録</h1><p class="hrow"><a href="/admin">← 管理機能</a><a href="/admin/catalog">書籍一覧</a><a href="/admin/import">CSV一括登録</a></p>
      <div class="box sans" id="batch"><h2>連続登録(カメラ・バーコードリーダー)</h2>
        <p class="muted" style="font-size:13px;margin-top:0">本の裏表紙のバーコード(978・979から始まる上段)や雑誌のバーコード(491から始まる)を次々に読み取って一覧に追加し、確認してからまとめて登録します。USBなどのバーコードリーダーは、下の入力欄にカーソルを置いて読み取ってください(読み取るたびに一覧へ追加されます)。初めての雑誌は、登録時に一覧で雑誌名を一度だけ入力します。</p>
        <div class="scan"><div>
          <button class="secondary" type="button" id="isbnCamBtn">カメラで読み取る</button>
          <div id="isbnCamWrap" class="cam wide" hidden><video id="isbnVideo" playsinline muted></video><div class="frame wide"></div></div>
          <p id="isbnHint" class="muted" role="status" style="font-size:12px;min-height:1.6em"></p>
          <label class="f">手入力・リーダー読み取り<input type="text" id="isbnHid" inputmode="numeric" autocomplete="off" placeholder="ISBNか雑誌の番号を入力して Enter" /></label>
          <div class="hrow" style="margin-top:12px"><label class="f" style="min-width:160px">棚(全冊共通・任意)<select id="bShelf"><option value="">未設定</option>{shelves.map((s) => <option value={s.id}>{s.kind}{s.number}({s.tiers}段)</option>)}</select></label>
            <label class="f" style="width:100px">段<input type="number" id="bTier" min={1} max={99} /></label></div>
        </div><div>
          <table class="t scanlist"><thead><tr><th>番号</th><th>状態</th><th></th></tr></thead><tbody id="isbnList"><tr class="empty"><td colspan={3} class="muted">まだ読み取っていません</td></tr></tbody></table>
          <p id="isbnLast" class="muted" role="status"></p>
          <div class="hrow" style="margin-top:12px"><button class="primary" type="button" id="isbnGo" disabled>まとめて登録</button><button class="secondary" type="button" id="isbnClear" disabled>一覧を空にする</button><span id="isbnSum" class="muted" style="font-size:13px"></span></div>
          <details id="isbnDoneWrap" hidden><summary></summary><ul class="list" id="isbnDone"></ul></details>
        </div></div></div>
      <div class="box sans"><h2>ISBNから所蔵を登録(1冊ずつ)</h2>
        <form method="post" action="/admin/catalog/register" class="stack" style="max-width:none;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));align-items:end"><Csrf token={csrf} />
          <label class="f">ISBN(10/13桁)か雑誌の番号<input type="text" name="isbn" required placeholder="978-4-00-310101-8" /></label>
          <label class="f">管理番号(空欄で自動採番 / 先行発行済みのしおり番号も可)<input type="text" name="control" placeholder="B000001" /></label>
          <label class="f">棚(任意)<select name="shelf_id"><option value="">未設定</option>{shelves.map((s) => <option value={s.id}>{s.kind}{s.number}({s.tiers}段)</option>)}</select></label>
          <label class="f">段(任意)<input type="number" name="tier" min={1} max={99} /></label>
          <label class="f">書名・雑誌名(取得できない場合や初めての雑誌)<input type="text" name="manual_title" /></label>
          <button class="primary" type="submit">登録</button></form>
        <p class="muted" style="font-size:12px">書誌は openBD / 国立国会図書館サーチ / Google Books から取得します。同じISBNの書誌は再利用され、複数冊を別の管理番号で登録できます。</p></div>
      <div class="box sans" id="manual"><h2>ISBNがない本を登録</h2>
        <form method="post" action="/admin/catalog/register-manual" class="stack" style="max-width:none;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));align-items:end"><Csrf token={csrf} />
          <label class="f">書名(必須)<input type="text" name="title" required maxlength={300} /></label>
          <label class="f">書名のよみ<input type="text" name="title_kana" maxlength={300} /></label>
          <label class="f">著者<input type="text" name="authors" maxlength={300} /></label>
          <label class="f">著者のよみ<input type="text" name="authors_kana" maxlength={300} /></label>
          <label class="f">出版社・発行元<input type="text" name="publisher" maxlength={200} /></label>
          <label class="f">出版日<input type="text" name="pub_date" maxlength={20} placeholder="2020-04" /></label>
          <label class="f">シリーズ<input type="text" name="series" maxlength={200} /></label>
          <label class="f">分類(NDC)<input type="text" name="ndc" inputmode="decimal" placeholder="913.6" /></label>
          <label class="f">冊数<input type="number" name="count" min={1} max={20} value="1" required /></label>
          <label class="f">管理番号(1冊のときだけ指定可・空欄で自動)<input type="text" name="control" placeholder="B000001" /></label>
          <label class="f">棚(任意)<select name="shelf_id"><option value="">未設定</option>{shelves.map((s) => <option value={s.id}>{s.kind}{s.number}({s.tiers}段)</option>)}</select></label>
          <label class="f">段(任意)<input type="number" name="tier" min={1} max={99} /></label>
          <NdcGuide />
          <button class="primary" type="submit">登録</button></form></div>
    </Page>), ['/scanner.js', '/isbnbatch.js', '/ndcguide.js']);
});

// ================= 書籍一覧 =================
admin.get('/admin/catalog', async (c) => {
  const q = (c.req.query('q') || '').trim().slice(0, 100), page = Math.min(100_000, Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1));
  const sorts = [...SORTS, ['control', '管理番号順']] as const;
  const sort = sorts.find(([v]) => v === c.req.query('sort'))?.[0] ?? 'new';
  // 管理番号順は、その本の一番小さい番号で並べる(冊子がない本は最後)
  const first = "(SELECT MIN(control_number) FROM items i WHERE i.manifestation_id=m.id AND i.status<>'withdrawn')";
  const order = sort === 'control' ? `${first} IS NULL, ${first}, m.id` : orderBy(sort);
  const link = (s: string, p = 1) => `/admin/catalog?q=${encodeURIComponent(q)}&sort=${s}&page=${p}`;
  // instr を使う(D1の LIKE はパターンが50バイトまで)
  const binds: (string | number)[] = [];
  const where = q ? 'WHERE ' + matchAny(['m.title', 'm.title_kana', 'm.authors', 'm.authors_kana', 'm.isbn13', 'm.jan'], q, binds) : '';
  const total = (await c.env.DB.prepare(`SELECT COUNT(*) n FROM manifestations m ${where}`).bind(...binds).first<{ n: number }>())?.n ?? 0;
  const rows = (await c.env.DB.prepare(`SELECT m.id,m.title,m.authors,COALESCE(m.isbn13,m.jan) isbn13,(SELECT COUNT(*) FROM items i WHERE i.manifestation_id=m.id AND i.status<>'withdrawn') n FROM manifestations m ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...binds, PAGE_SIZE, (page - 1) * PAGE_SIZE).all<any>()).results;
  const copies = await loadCopies(c.env.DB, rows.map((r) => r.id)), shelves = await activeShelves(c.env.DB);
  const noNdc = (await c.env.DB.prepare(`SELECT COUNT(*) n FROM manifestations WHERE ${NO_NDC}`).first<{ n: number }>())?.n ?? 0;
  return AL(c, '書籍一覧', (
    <Page><h1 class="pt">書籍一覧</h1><p class="hrow"><a href="/admin">← 管理機能</a><a href="/admin/register">本の登録</a></p>
      <form method="get" class="hrow" style="margin:0 0 12px"><input type="hidden" name="sort" value={sort} /><input type="search" name="q" value={q} placeholder="書名・著者・ISBN" style="max-width:360px" /><button class="secondary" type="submit">絞り込み</button></form>
      {noNdc > 0 && <div class="box sans" id="ndcFill"><p style="margin:0 0 8px">分類番号(NDC)・読み・価格のどれかがない本が{noNdc}冊あります。</p>
        <button type="button" class="secondary" id="ndcGo" data-total={noNdc}>まとめて取得</button> <a href="/admin/ndl-check" style="text-decoration:underline">国立国会図書館への接続を確認</a>
        <p class="muted" id="ndcMsg" role="status" style="margin:8px 0 0;font-size:13px"></p><ul class="muted" id="ndcNg" style="font-size:12px;margin:4px 0 0"></ul></div>}
      <p class="meta">{total}件</p>
      <nav class="sortbar" aria-label="並べ替え">{sorts.map(([v, l]) => <a href={link(v)} aria-current={sort === v ? 'true' : undefined}>{l}</a>)}</nav>
      <BulkMove csrf={c.get('csrf')} back={link(sort, page)} shelves={shelves}><div class="tablewrap"><table class="t books"><thead><tr><th>書名</th><th>著者</th><th>ISBN / JAN</th><th>所蔵</th><th></th></tr></thead><tbody>
        {rows.length === 0 && <tr><td colspan={5} class="muted">該当する本がありません。</td></tr>}
        {rows.map((r) => <tr><td><a href={`/books/${r.id}`}>{r.title}</a><PickList copies={copies.filter((x) => x.mid === r.id)} /></td><td>{r.authors}</td><td>{r.isbn13}</td><td>{r.n}冊</td><td><a class="secondary small" href={`/admin/books/${r.id}`}>所蔵一覧・編集</a></td></tr>)}</tbody></table></div></BulkMove>
      <Pager page={page} total={total} href={(p) => link(sort, p)} />
    </Page>), ['/bulkmove.js', '/ndcfill.js']);
});
/** 所蔵(冊子)を1件登録。管理番号が先行発行済み(書誌未登録)ならそのしおりに紐付け */
export async function registerItem(db: D1Database, manifestationId: string, control: number | null, shelfId: string | null, tier: number | null): Promise<{ ok: true; control: number } | { ok: false; error: string }> {
  if (shelfId) {
    const sh = await db.prepare('SELECT tiers FROM shelves WHERE id=?').bind(shelfId).first<{ tiers: number }>();
    if (!sh) return { ok: false, error: '棚が存在しません' };
    if (tier == null || tier < 1 || tier > sh.tiers) return { ok: false, error: `段は1〜${sh.tiers}で指定してください` };
  } else tier = null;
  let n = control;
  if (n == null) n = (await allocateControlNumbers(db, 1))[0];
  else {
    const ex = await db.prepare('SELECT id,manifestation_id FROM items WHERE control_number=?').bind(n).first<{ id: string; manifestation_id: string | null }>();
    if (ex) {
      if (ex.manifestation_id) return { ok: false, error: `${formatControl(n)} は既に別の資料に使われています` };
      const r = await db.prepare('UPDATE items SET manifestation_id=?, shelf_id=?, tier=? WHERE id=? AND manifestation_id IS NULL').bind(manifestationId, shelfId, tier, ex.id).run();
      return r.meta.changes === 1 ? { ok: true, control: n } : { ok: false, error: '他の操作と競合しました' };
    }
    await db.prepare("UPDATE settings SET value=? WHERE key='next_control_number' AND CAST(value AS INTEGER)<?").bind(String(n + 1), n + 1).run();
  }
  try { await db.prepare('INSERT INTO items(id,control_number,manifestation_id,shelf_id,tier) VALUES(?,?,?,?,?)').bind(uuid(), n, manifestationId, shelfId, tier).run(); }
  catch { return { ok: false, error: `${formatControl(n)} は既に使われています` }; }
  return { ok: true, control: n };
}
/** ISBN(または雑誌のJAN)から書誌を用意して所蔵を1件登録(フォーム登録・連続登録で共用) */
async function registerByIsbn(db: D1Database, googleKey: string | undefined, f: { isbn: string; control?: string; shelf_id?: string; tier?: string | number; manual_title?: string; again?: boolean }, prefetched?: Map<string, Lookup>): Promise<{ ok: true; control: number; mid: string; title: string } | { ok: false; error: string; need_title?: boolean; owned?: number }> {
  const mag = parseMagazineJan(String(f.isbn ?? ''));
  const isbn = mag ? '' : normalizeIsbn(String(f.isbn ?? '')); if (!mag && !isbn) return { ok: false, error: 'ISBNが正しくありません(10桁/13桁・チェックディジットを検証しています)' };
  const ctlRaw = String(f.control ?? '').trim(); const ctl = ctlRaw ? parseControl(ctlRaw) : null;
  if (ctlRaw && !ctl) return { ok: false, error: '管理番号の形式が正しくありません' };
  let mid: string | null = null;
  if (mag) {
    const issue = await upsertMagazineIssue(db, mag, String(f.manual_title ?? ''));
    if (!issue) return { ok: false, need_title: true, error: '初めての雑誌です。雑誌名を入力してください' };
    mid = issue.id;
  } else if (isbn) mid = (await db.prepare('SELECT id FROM manifestations WHERE isbn13=?').bind(isbn).first<{ id: string }>())?.id ?? null;
  if (!mid && isbn) {
    let found = prefetched?.get(isbn);
    if (!found) { const report: string[] = []; found = { data: await lookupIsbn(isbn, report, googleKey), report }; }
    const b = found.data, report = found.report;
    if (b) mid = await upsertManifestation(db, b);
    else if (String(f.manual_title ?? '').trim()) mid = await upsertManifestation(db, { isbn13: isbn, title: String(f.manual_title).trim().slice(0, 200), authors: '', publisher: '', source: '手入力' });
    else return { ok: false, need_title: true, error: `書誌を取得できませんでした(${report.join(' / ')})。書名を手入力して登録できます` };
  }
  if (!mid) return { ok: false, error: '登録できませんでした' };
  if (!f.again) {
    const have = await db.prepare("SELECT m.title,COUNT(i.id) n FROM manifestations m JOIN items i ON i.manifestation_id=m.id AND i.status<>'withdrawn' WHERE m.id=? GROUP BY m.id").bind(mid).first<{ title: string; n: number }>();
    if (have) return { ok: false, owned: have.n, error: `「${have.title}」はすでに${have.n}冊あります` };
  }
  const tier = f.tier ? parseInt(String(f.tier), 10) : null;
  const r = await registerItem(db, mid, ctl, String(f.shelf_id ?? '') || null, tier);
  if (!r.ok) return r;
  const title = (await db.prepare('SELECT title FROM manifestations WHERE id=?').bind(mid).first<{ title: string }>())?.title ?? '';
  return { ok: true, control: r.control, mid, title };
}
admin.post('/admin/catalog/register', async (c) => {
  const f = await c.req.parseBody(), db = c.env.DB, u = c.get('user')!;
  const r = await registerByIsbn(db, c.env.GOOGLE_BOOKS_API_KEY, { ...(f as any), again: f.again === '1' });
  if (!r.ok && r.owned) return AL(c, '本の登録', (
    <Page narrow><h1 class="pt">すでに持っている本です</h1><p>{r.error}。</p>
      <form method="post" action="/admin/catalog/register" class="hrow"><Csrf token={c.get('csrf')} />
        {['isbn', 'control', 'shelf_id', 'tier', 'manual_title'].map((k) => <input type="hidden" name={k} value={String(f[k] ?? '')} />)}
        <input type="hidden" name="again" value="1" /><button class="primary" type="submit">もう1冊登録する</button><a class="secondary" href="/admin/register">登録しない</a></form></Page>));
  if (!r.ok) return go(c, '/admin/register', undefined, r.error);
  await audit(db, u, 'item_register', r.mid, { control: r.control }); return go(c, '/admin/register', `${formatControl(r.control)} を登録しました`);
});
/** 管理番号と棚の指定を、書誌を作る前に確かめる */
async function checkPlace(db: D1Database, control: string, shelfId: string, tierRaw: string): Promise<{ ok: true; control: number | null; shelfId: string | null; tier: number | null } | { ok: false; error: string }> {
  const n = control.trim() ? parseControl(control) : null;
  if (control.trim() && !n) return { ok: false, error: '管理番号の形式が正しくありません' };
  if (n && await db.prepare('SELECT 1 FROM items WHERE control_number=? AND manifestation_id IS NOT NULL').bind(n).first()) return { ok: false, error: `${formatControl(n)} は既に別の資料に使われています` };
  if (!shelfId) return { ok: true, control: n, shelfId: null, tier: null };
  const sh = await db.prepare('SELECT tiers FROM shelves WHERE id=?').bind(shelfId).first<{ tiers: number }>();
  if (!sh) return { ok: false, error: '棚が存在しません' };
  const tier = parseInt(tierRaw, 10);
  if (!(tier >= 1 && tier <= sh.tiers)) return { ok: false, error: `段は1〜${sh.tiers}で指定してください` };
  return { ok: true, control: n, shelfId, tier };
}
admin.post('/admin/catalog/register-manual', async (c) => {
  const f = await c.req.parseBody(), db = c.env.DB, u = c.get('user')!;
  const s = (k: string, max: number) => String(f[k] ?? '').trim().slice(0, max);
  const fail = (e: string) => go(c, '/admin/register', undefined, e);
  const title = s('title', 300), count = Number(s('count', 3) || '1');
  if (!title) return fail('書名を入力してください');
  if (!Number.isInteger(count) || count < 1 || count > 20) return fail('冊数は1〜20で指定してください');
  if (count > 1 && s('control', 20)) return fail('管理番号は1冊のときだけ指定できます');
  const place = await checkPlace(db, s('control', 20), s('shelf_id', 64), s('tier', 3));
  if (!place.ok) return fail(place.error);
  const mid = uuid();
  await db.prepare("INSERT INTO manifestations(id,title,title_kana,authors,publisher,pub_date,series,ndc,authors_kana,source) VALUES(?,?,?,?,?,?,?,?,?,'手入力')")
    .bind(mid, title, s('title_kana', 300) || null, s('authors', 300), s('publisher', 200), s('pub_date', 20) || null, s('series', 200) || null, s('ndc', 20) || null, s('authors_kana', 300) || null).run();
  const nums: string[] = [];
  for (let i = 0; i < count; i++) {
    const r = await registerItem(db, mid, place.control, place.shelfId, place.tier);
    if (!r.ok) return go(c, '/admin/books/' + mid, undefined, r.error);
    nums.push(formatControl(r.control));
  }
  await audit(db, u, 'item_register', mid, { controls: nums, via: 'manual' });
  return go(c, '/admin/books/' + mid, `${nums.join('、')} を登録しました`);
});
/** 登録済みの本に冊子を追加する(ISBNの有無を問わない) */
admin.post('/admin/books/:id/items', async (c) => {
  const id = c.req.param('id'), f = await c.req.parseBody(), db = c.env.DB, back = '/admin/books/' + id;
  if (!await db.prepare('SELECT 1 FROM manifestations WHERE id=?').bind(id).first()) return c.text('not found', 404);
  const place = await checkPlace(db, String(f.control ?? ''), String(f.shelf_id ?? ''), String(f.tier ?? ''));
  if (!place.ok) return go(c, back, undefined, place.error);
  const r = await registerItem(db, id, place.control, place.shelfId, place.tier);
  if (!r.ok) return go(c, back, undefined, r.error);
  await audit(db, c.get('user'), 'item_register', id, { control: r.control, via: 'add_copy' });
  return go(c, back, `${formatControl(r.control)} を追加しました`);
});
/** まだ書誌がないISBNだけを外部へまとめて問い合わせる */
async function prefetchBooks(db: D1Database, googleKey: string | undefined, isbns: string[]): Promise<Map<string, Lookup>> {
  const want = [...new Set(isbns.filter(Boolean))]; if (!want.length) return new Map();
  const have = new Set((await db.prepare(`SELECT isbn13 FROM manifestations WHERE isbn13 IN (${want.map(() => '?').join(',')})`).bind(...want).all<{ isbn13: string }>()).results.map((x) => x.isbn13));
  return lookupIsbns(want.filter((x) => !have.has(x)), googleKey);
}
/** 連続登録(カメラ/リーダー)から最大 LOOKUP_BATCH_MAX 冊ずつ呼ばれるJSON API。管理番号は自動採番。結果は送った順 */
admin.post('/admin/catalog/register-batch', async (c) => {
  const u = c.get('user')!, db = c.env.DB; let f: any; try { f = await c.req.json(); } catch { return c.json({ ok: false, error: '不正なリクエストです' }, 400); }
  const items: any[] = Array.isArray(f?.items) ? f.items : [];
  if (!items.length || items.length > LOOKUP_BATCH_MAX) return c.json({ ok: false, error: `1回に登録できるのは1〜${LOOKUP_BATCH_MAX}冊です` }, 400);
  const found = await prefetchBooks(db, c.env.GOOGLE_BOOKS_API_KEY, items.map((x) => normalizeIsbn(String(x?.isbn ?? '')) ?? ''));
  const results: object[] = [];
  for (const it of items) {
    try {
      const r = await registerByIsbn(db, c.env.GOOGLE_BOOKS_API_KEY, { isbn: String(it?.isbn ?? ''), shelf_id: String(f.shelf_id ?? ''), tier: f.tier ? String(f.tier) : '', manual_title: String(it?.manual_title ?? ''), again: it?.again === true }, found);
      if (!r.ok) { results.push(r); continue; }
      await audit(db, u, 'item_register', r.mid, { control: r.control, via: 'batch' });
      results.push({ ok: true, control: formatControl(r.control), title: r.title });
    } catch (e) { console.error('連続登録に失敗', e); results.push({ ok: false, error: '登録できませんでした。もう一度お試しください' }); }
  }
  return c.json({ ok: true, results });
});
admin.get('/admin/books/:id', async (c) => {
  const id = c.req.param('id'), csrf = c.get('csrf');
  const m = await c.env.DB.prepare('SELECT * FROM manifestations WHERE id=?').bind(id).first<any>(); if (!m) return c.text('not found', 404);
  const items = (await c.env.DB.prepare(`SELECT i.control_number,i.status,i.tier,i.call_number,s.kind sk,s.number sn FROM items i LEFT JOIN shelves s ON s.id=i.shelf_id WHERE i.manifestation_id=? ORDER BY i.control_number`).bind(id).all<any>()).results;
  const shelves = await activeShelves(c.env.DB);
  return AL(c, m.title, (
    <Page><p class="sans"><a href="/admin/catalog" style="text-decoration:underline">← 書誌・所蔵管理</a></p><h1 class="pt">{m.title}</h1>
      <div class="detail"><img class="cover" src={`/cover/${m.id}?v=${Date.now()}`} alt="" /><div class="sans">
        <p>{[m.authors, m.publisher, m.jan ? `雑誌JAN ${m.jan}` : m.isbn13 ? `ISBN ${m.isbn13}` : 'ISBNなし'].filter(Boolean).join(' / ')}<br /><span class="muted">取得元: {m.source}</span></p>
        <div class="hrow">{m.isbn13 && <form method="post" action={`/admin/books/${id}/refetch`}><Csrf token={csrf} /><button class="secondary small" type="submit">書誌情報を再取得</button></form>}
        <form method="post" action={`/admin/books/${id}/cover-reset`}><Csrf token={csrf} /><button class="secondary small" type="submit">書影を再検索</button></form></div>
        <h2 class="section-title">書誌を編集</h2>
        <form method="post" action={`/admin/books/${id}/update`} class="stack"><Csrf token={csrf} />
          <label class="f">書名<input type="text" name="title" value={m.title} required /></label><label class="f">著者<input type="text" name="authors" value={m.authors} /></label>
          <label class="f">出版社<input type="text" name="publisher" value={m.publisher} /></label><label class="f">{m.jan ? '雑誌名(直すと次の号から反映)' : 'シリーズ'}<input type="text" name="series" value={m.series ?? ''} /></label>
          <label class="f">分類(NDC)<input type="text" name="ndc" value={m.ndc ?? ''} inputmode="decimal" placeholder="913.6" /></label><label class="f">件名<input type="text" name="subjects" value={m.subjects ?? ''} /></label>
          <label class="f">書名のよみ<input type="text" name="title_kana" value={m.title_kana ?? ''} /></label><label class="f">著者のよみ<input type="text" name="authors_kana" value={m.authors_kana ?? ''} /></label>
          <label class="f">内容<textarea name="description" rows={6} maxlength={2000}>{m.description ?? ''}</textarea></label>
          <NdcGuide />
          <div><button class="primary" type="submit">保存</button></div></form></div></div>
      <h2 class="section-title">所蔵冊子</h2>
      <div class="tablewrap"><table class="t"><thead><tr><th>管理番号</th><th>所在</th><th>状態</th><th></th></tr></thead><tbody>{items.map((i) => <tr><td>{formatControl(i.control_number)}</td><td>{shelfName(i.sk, i.sn) ? `${shelfName(i.sk, i.sn)}・${i.tier}段` : '所蔵場所未登録'}</td><td>{statusBadge(i.status)}</td><td><a class="secondary small" href={`/admin/items/${formatControl(i.control_number)}`}>詳細</a></td></tr>)}</tbody></table></div>
      <div class="box sans" style="margin-top:14px"><h2>冊子を追加</h2><form method="post" action={`/admin/books/${id}/items`} class="hrow"><Csrf token={csrf} />
        <label class="f">管理番号(空欄で自動)<input type="text" name="control" placeholder="B000001" /></label>
        <label class="f">棚(任意)<select name="shelf_id"><option value="">未設定</option>{shelves.map((s) => <option value={s.id}>{s.kind}{s.number}({s.tiers}段)</option>)}</select></label>
        <label class="f" style="width:90px">段<input type="number" name="tier" min={1} max={99} /></label><button class="primary" type="submit" style="align-self:end">追加</button></form></div>
      <div class="box sans"><h2>登録ミスの場合</h2><p class="muted">この本の情報を削除し、冊子の管理番号を未登録のしおりに戻します。予約・気になった本・貸出履歴も消えます。本を手放した場合は、削除ではなく冊子の「除籍」を使ってください。</p>
        <form method="post" action={`/admin/books/${id}/delete`} data-confirm={`「${m.title}」の登録を削除します。元に戻せません。よろしいですか?`}><Csrf token={csrf} /><button class="danger" type="submit">この本の登録を削除</button></form></div>
    </Page>), ['/app.js', '/ndcguide.js']);
});
admin.post('/admin/books/:id/update', async (c) => {
  const f = await c.req.parseBody(), id = c.req.param('id'); const t = String(f.title ?? '').trim(); if (!t) return go(c, '/admin/books/' + id, undefined, '書名は必須です');
  const s = (k: string) => String(f[k] ?? '').trim().slice(0, 500) || null;
  await c.env.DB.prepare("UPDATE manifestations SET title=?,authors=?,publisher=?,series=?,ndc=?,subjects=?,updated_at=datetime('now') WHERE id=?").bind(t.slice(0, 300), s('authors') ?? '', s('publisher') ?? '', s('series'), s('ndc'), s('subjects'), id).run();
  // 読みと内容は、送られてきたときだけ変える
  const extra = ([['title_kana', 500], ['authors_kana', 500], ['description', 2000]] as const).filter(([k]) => k in f);
  if (extra.length) await c.env.DB.prepare(`UPDATE manifestations SET ${extra.map(([k]) => `${k}=?`).join(',')} WHERE id=?`).bind(...extra.map(([k, max]) => String(f[k]).trim().slice(0, max) || null), id).run();
  const jan = (await c.env.DB.prepare('SELECT jan FROM manifestations WHERE id=?').bind(id).first<{ jan: string | null }>())?.jan;
  const mag = jan ? parseMagazineJan(jan) : null;
  if (mag && s('series')) await c.env.DB.prepare('UPDATE magazines SET title=? WHERE code=?').bind(s('series'), mag.key).run();
  await audit(c.env.DB, c.get('user'), 'manifestation_update', id); return go(c, '/admin/books/' + id, '保存しました');
});
admin.post('/admin/books/:id/cover-reset', async (c) => {
  const id = c.req.param('id'); await c.env.DB.prepare("UPDATE manifestations SET cover_failed_urls='[]' WHERE id=?").bind(id).run();
  const cache = (caches as any).default as Cache; await cache.delete(new Request(new URL('/cover-cache/' + id, c.req.url).toString())); return go(c, '/admin/books/' + id, '書影を再検索できる状態にしました');
});

// 書誌情報の再取得: 外部に問い合わせて今の内容と並べ、選んだ項目だけを置き換える(手で直した内容を勝手に上書きしない)
const REFETCH = [['title', 'title', '書名', 300], ['title_kana', 'titleKana', '書名(読み)', 300], ['subtitle', 'subtitle', '副書名', 300], ['authors', 'authors', '著者', 500], ['authors_kana', 'authorsKana', '著者(読み)', 500], ['price', 'price', '価格(本体・円)', 10], ['publisher', 'publisher', '出版社', 500],
  ['pub_date', 'pubDate', '出版日', 20], ['series', 'series', 'シリーズ', 500], ['ndc', 'ndc', '分類(NDC)', 20], ['subjects', 'subjects', '件名', 500], ['description', 'description', '内容', 2000], ['cover_url', 'coverUrl', '書影の取得先', 500]] as const;
/** 取得した内容のうち、今と違う項目 */
function refetchDiff(m: any, b: object) {
  return REFETCH.map(([col, key, label, max]) => ({ col, label, now: String(m[col] ?? ''), next: String((b as any)[key] ?? '').trim().slice(0, max) }))
    .filter((r) => r.next && r.next !== r.now && (r.col !== 'cover_url' || isAllowedCoverUrl(r.next)));
}
async function applyRefetch(db: D1Database, id: string, picked: { col: (typeof REFETCH)[number][0]; v: string }[], source: string, reqUrl: string): Promise<boolean> {
  // 列名は REFETCH の固定値だけを使う
  const sets = picked.map((r) => `${r.col}=?`), cover = picked.some((r) => r.col === 'cover_url');
  if (cover) sets.push("cover_failed_urls='[]'");
  const r = await db.prepare(`UPDATE manifestations SET ${sets.join(',')}, source=?, updated_at=datetime('now') WHERE id=?`).bind(...picked.map((x) => x.v), source.slice(0, 100), id).run();
  if (r.meta.changes && cover) await (caches as any).default.delete(new Request(new URL('/cover-cache/' + id, reqUrl).toString()));
  return !!r.meta.changes;
}
/** 選んだ冊子の本をまとめて再取得する。1回の呼び出しで REFETCH_STEP 冊(public/bulkmove.js が繰り返し呼ぶ) */
const REFETCH_STEP = 3;
admin.post('/admin/api/refetch', async (c) => {
  const db = c.env.DB, f = await c.req.json<{ codes?: unknown[]; after?: string; overwrite?: boolean }>().catch(() => ({} as { codes?: unknown[]; after?: string; overwrite?: boolean }));
  const codes = (Array.isArray(f.codes) ? f.codes : []).map((x) => parseControl(String(x))).filter((n): n is number => !!n).slice(0, 1000);
  const rows = (await db.prepare(`SELECT * FROM manifestations WHERE id IN (SELECT manifestation_id FROM items WHERE control_number IN (SELECT value FROM json_each(?))) AND id>? ORDER BY id LIMIT ?`)
    .bind(JSON.stringify(codes), String(f.after ?? ''), REFETCH_STEP).all<any>()).results;
  const found = await lookupIsbns(rows.map((r) => r.isbn13).filter(Boolean), c.env.GOOGLE_BOOKS_API_KEY, NDL_REFETCH_TIMEOUT_MS);
  const results: { title: string; updated?: string; reason?: string }[] = [];
  for (const m of rows) {
    if (!m.isbn13) { results.push({ title: m.title, reason: 'ISBNがないため対象外です' }); continue; }
    const { data, report } = found.get(m.isbn13)!;
    if (!data) { results.push({ title: m.title, reason: `取得できませんでした(${report.join(' / ')})` }); continue; }
    const picked = refetchDiff(m, data).filter((r) => f.overwrite || !r.now);
    if (picked.length) await applyRefetch(db, m.id, picked.map((r) => ({ col: r.col, v: r.next })), data.source, c.req.url);
    const failed = report.filter((x) => /HTTP|時間切れ|接続失敗|中断/.test(x)).join(' / ');
    results.push({ title: m.title, updated: picked.map((r) => r.label).join('・'), reason: failed || undefined });
  }
  const n = results.filter((x) => x.updated).length;
  if (n) await audit(db, c.get('user'), 'manifestation_refetch_bulk', undefined, { count: n, overwrite: !!f.overwrite });
  return c.json({ ok: true, results, next: rows.length === REFETCH_STEP ? rows[rows.length - 1]!.id : null });
});
admin.post('/admin/books/:id/refetch', async (c) => {
  const id = c.req.param('id'), back = '/admin/books/' + id, csrf = c.get('csrf');
  const m = await c.env.DB.prepare('SELECT * FROM manifestations WHERE id=?').bind(id).first<any>(); if (!m) return c.text('not found', 404);
  if (!m.isbn13) return go(c, back, undefined, 'ISBNがないため再取得できません');
  const report: string[] = [], b = await lookupIsbn(m.isbn13, report, c.env.GOOGLE_BOOKS_API_KEY, NDL_REFETCH_TIMEOUT_MS);
  if (!b) return go(c, back, undefined, `書誌情報を取得できませんでした(${report.join(' / ')})`);
  const rows = refetchDiff(m, b);
  return AL(c, '書誌情報の再取得', (
    <Page narrow><p class="sans"><a href={back}>← 書誌の編集に戻る</a></p><h1 class="pt">書誌情報の再取得</h1>
      <p class="sans"><strong>{m.title}</strong><br /><span class="muted">ISBN {m.isbn13} / 取得元: {b.source}</span></p>
      {report.length > 0 && <p class="sans muted">取得できなかった取得元: {report.join(' / ')}</p>}
      {rows.length === 0 ? <p class="sans">今の内容と違う項目はありませんでした。</p> : (
        <form method="post" action={`${back}/refetch/apply`} class="stack sans"><Csrf token={csrf} /><input type="hidden" name="source" value={b.source} />
          <p class="muted">置き換える項目にチェックを入れてください。空欄だった項目には最初からチェックが入っています。</p>
          {rows.map((r) => <label class="refetch"><input type="checkbox" name="use" value={r.col} checked={!r.now} />
            <span><strong>{r.label}</strong>{r.col === 'cover_url' ? <span class="muted">{r.now ? '別の画像に差し替えます' : '書影を登録します'}</span> : <><span class="muted">今: {r.now || '(空欄)'}</span><span>取得: {r.next}</span></>}</span>
            <input type="hidden" name={'v_' + r.col} value={r.next} /></label>)}
          <div><button class="primary" type="submit">選んだ項目を保存</button></div></form>)}
    </Page>));
});
admin.post('/admin/books/:id/refetch/apply', async (c) => {
  const id = c.req.param('id'), back = '/admin/books/' + id, f = await c.req.parseBody({ all: true }), db = c.env.DB;
  const use = [f.use ?? []].flat().map(String);
  const picked = REFETCH.map(([col, , , max]) => ({ col, v: use.includes(col) ? String(f['v_' + col] ?? '').trim().slice(0, max) : '' }))
    .filter((r) => r.v && (r.col !== 'cover_url' || isAllowedCoverUrl(r.v)));
  if (!picked.length) return go(c, back, undefined, '置き換える項目が選ばれていません');
  if (!(await applyRefetch(db, id, picked, String(f.source ?? ''), c.req.url))) return c.text('not found', 404);
  await audit(db, c.get('user'), 'manifestation_refetch', id, { fields: picked.map((x) => x.col) });
  return go(c, back, `${picked.length}項目を更新しました`);
});

// ================= 資料詳細(管理) =================
admin.get('/admin/items/:code', async (c) => {
  const n = parseControl(c.req.param('code')); if (!n) return c.text('管理番号が不正です', 400);
  const it = await findItemByControl(c.env.DB, n);
  if (!it) return AL(c, '資料が見つかりません', <Page><h1 class="pt">{formatControl(n)} は登録されていません</h1><p class="sans"><a href="/admin/locate" style="text-decoration:underline">所在確認に戻る</a></p></Page>);
  const hist = (await c.env.DB.prepare('SELECT l.loaned_at,l.returned_at,l.due_date,u.display_name FROM loans l JOIN users u ON u.id=l.user_id WHERE l.item_id=? ORDER BY l.loaned_at DESC LIMIT 20').bind(it.id).all<any>()).results;
  const csrf = c.get('csrf'), shelves = await activeShelves(c.env.DB);
  return AL(c, formatControl(n), (
    <Page><p class="sans"><a href="/admin/locate" style="text-decoration:underline">← 所在確認</a></p><h1 class="pt">{formatControl(n)}　{it.title ?? '(書誌未登録)'}</h1>
      <table class="t" style="max-width:640px"><tbody>
        <tr><th>ISBN</th><td>{it.isbn13 ?? ''}</td></tr><tr><th>状態</th><td>{statusBadge(it.status)}{it.loan_user_name ? ` 貸出先: ${it.loan_user_name}(返却期限 ${it.due_date})` : ''}</td></tr>
        <tr><th>所蔵場所</th><td class="loc">{it.shelf_name && it.tier ? `${it.shelf_name}・${it.tier}段` : '所蔵場所未登録'}</td></tr></tbody></table>
      <div class="hrow sans" style="margin:16px 0">{it.manifestation_id && <a class="secondary" href={`/admin/books/${it.manifestation_id}`}>書誌を開く</a>}<a class="secondary" href="/admin/relocate">まとめて場所を変更</a>
        {it.status === 'available' && <form method="post" action={`/admin/items/${n}/withdraw`} data-confirm="この資料を除籍します。よろしいですか?"><Csrf token={csrf} /><button class="danger" type="submit">除籍する</button></form>}
        {it.manifestation_id && it.status !== 'on_loan' && <form method="post" action={`/admin/items/${n}/unregister`} data-confirm={`${formatControl(n)} の登録を取り消し、未登録のしおりに戻します。この冊子の貸出履歴も消えます。よろしいですか?`}><Csrf token={csrf} /><button class="danger" type="submit">登録を取り消す(登録ミス)</button></form>}
        {it.status === 'withdrawn' && <form method="post" action={`/admin/items/${n}/restore`}><Csrf token={csrf} /><button class="secondary" type="submit">除籍を取り消す</button></form>}</div>
      {it.status !== 'withdrawn' && <LocationForm control={n} shelves={shelves} csrf={csrf} from="item" />}
      <h2 class="section-title">貸出履歴</h2><div class="tablewrap"><table class="t"><thead><tr><th>貸出日</th><th>利用者</th><th>返却期限</th><th>返却日</th></tr></thead><tbody>{hist.map((h) => <tr><td>{fmtDate(h.loaned_at)}</td><td>{h.display_name}</td><td>{h.due_date}</td><td>{fmtDate(h.returned_at)}</td></tr>)}</tbody></table></div>
    </Page>), ['/app.js']);
});
admin.post('/admin/items/:n/withdraw', async (c) => {
  const n = Number(c.req.param('n')); const r = await c.env.DB.prepare("UPDATE items SET status='withdrawn', withdrawn_at=datetime('now') WHERE control_number=? AND status='available'").bind(n).run();
  if (r.meta.changes !== 1) return go(c, '/admin/items/' + formatControl(n), undefined, '除籍できません(貸出中、または既に除籍済み)');
  await audit(c.env.DB, c.get('user'), 'withdraw', String(n)); return go(c, '/admin/items/' + formatControl(n), '除籍しました');
});
admin.post('/admin/items/:n/restore', async (c) => {
  const n = Number(c.req.param('n')); await c.env.DB.prepare("UPDATE items SET status='available', withdrawn_at=NULL WHERE control_number=? AND status='withdrawn'").bind(n).run();
  await audit(c.env.DB, c.get('user'), 'restore', String(n)); return go(c, '/admin/items/' + formatControl(n), '除籍を取り消しました');
});

// ================= 管理しおり =================
admin.get('/admin/bookmarks', async (c) => {
  const csrf = c.get('csrf'); const nx = await c.env.DB.prepare("SELECT value FROM settings WHERE key='next_control_number'").first<{ value: string }>();
  return AL(c, '管理しおり', (
    <Page><h1 class="pt">管理しおり</h1><p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a></p>
      <div class="box sans"><h2>登録前のしおりを先行発行</h2><form method="post" action="/admin/bookmarks/issue" class="hrow"><Csrf token={csrf} />
        <label class="f">発行枚数<input type="number" name="count" min={1} max={500} value="20" /></label><button class="primary" type="submit" style="align-self:end">発行して印刷</button></form>
        <p class="muted" style="font-size:12px">次に発行される番号: {formatControl(Number(nx?.value ?? 1))}。管理番号は連番で、原則再利用しません。</p></div>
      <div class="box sans"><h2>範囲を指定して印刷(再印刷)</h2><form method="get" action="/admin/bookmarks/print" class="hrow">
        <label class="f">開始番号<input type="text" name="from" placeholder="B000001" required /></label><label class="f">終了番号<input type="text" name="to" placeholder="B000040" required /></label><button class="primary" type="submit" style="align-self:end">印刷プレビュー</button></form>
        <p class="muted" style="font-size:12px">印刷順: 登録済み → 未登録の順、各群は番号昇順。A4(1枚あたり4×4)</p></div>
    </Page>));
});
admin.post('/admin/bookmarks/issue', async (c) => {
  const f = await c.req.parseBody(); const count = Math.min(500, Math.max(1, parseInt(String(f.count ?? '0'), 10) || 0)); if (!count) return go(c, '/admin/bookmarks', undefined, '枚数が不正です');
  const nums = await allocateControlNumbers(c.env.DB, count);
  for (let i = 0; i < nums.length; i += 40) await c.env.DB.batch(nums.slice(i, i + 40).map((n) => c.env.DB.prepare('INSERT INTO items(id,control_number) VALUES(?,?)').bind(uuid(), n)));
  await audit(c.env.DB, c.get('user'), 'bookmark_issue', undefined, { from: nums[0], to: nums[nums.length - 1] });
  return c.redirect(`/admin/bookmarks/print?from=${nums[0]}&to=${nums[nums.length - 1]}`);
});
admin.get('/admin/bookmarks/print', async (c) => {
  const a = parseControl(c.req.query('from') || ''), b = parseControl(c.req.query('to') || ''); if (!a || !b || b < a || b - a > 1000) return go(c, '/admin/bookmarks', undefined, '範囲の指定が正しくありません(最大1000枚)');
  const rows = (await c.env.DB.prepare('SELECT i.control_number n,m.title FROM items i LEFT JOIN manifestations m ON m.id=i.manifestation_id WHERE i.control_number BETWEEN ? AND ? ORDER BY (i.manifestation_id IS NULL), i.control_number').bind(a, b).all<any>()).results;
  const origin = new URL(c.req.url).origin;
  return AL(c, 'しおり印刷', (
    <Page><div class="hrow noprint sans" style="margin-bottom:16px"><button class="primary" type="button" data-print>印刷する</button><a class="secondary" href="/admin/bookmarks">戻る</a><span class="muted">{rows.length}枚(登録済み→未登録、各群は番号昇順)。存在しない番号は表示されません。</span></div>
      <div class="bm-sheet">{rows.map((r) => (<div class="bm"><div class="qr" dangerouslySetInnerHTML={{ __html: qrSvg(`${origin}/i/${formatControl(r.n)}`) }} />
        <div class="bc" style="width:92%" dangerouslySetInnerHTML={{ __html: code128Svg(controlDigits(r.n), { height: 40, module: 2 }) }} />
        <div class="no">{formatControl(r.n)}</div>{r.title ? <div class="tt">{r.title.slice(0, 40)}</div> : <><div class="tt">書名:</div><div class="blank"></div></>}</div>))}</div></Page>), ['/app.js']);
});

// ================= CSV一括登録 =================
// 無料プランはCPU時間が1回の呼び出しあたり10msのため、読み込む行数と画面に出す行数を抑える
const IMPORT_MAX_ROWS = 1000, IMPORT_SHOW_ROWS = 200;
admin.get('/admin/import', async (c) => {
  const jobs = (await c.env.DB.prepare('SELECT * FROM import_jobs ORDER BY created_at DESC LIMIT 10').all<any>()).results; const csrf = c.get('csrf');
  return AL(c, 'CSV一括登録', (
    <Page><h1 class="pt">CSV一括登録</h1><p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a></p>
      <div class="box sans"><form method="post" action="/admin/import" enctype="multipart/form-data" class="stack"><Csrf token={csrf} />
        <label class="f">CSVファイル(UTF-8。最低必須列: 管理番号, ISBN)<input type="file" name="file" accept=".csv,text/csv" required /></label>
        <p class="muted" style="font-size:12px">1行目は見出し(管理番号,ISBN)。既存の所蔵と管理番号が競合する行は保留され、既存データは変更されません。保留行は新しい番号を自動連番または手入力で割り当てられます。1ファイル{IMPORT_MAX_ROWS}行まで。登録は10行ずつ自動で分けて処理します。</p>
        <div><button class="primary" type="submit">検証して開始</button></div></form></div>
      <h2 class="section-title">最近のジョブ</h2><div class="tablewrap"><table class="t"><thead><tr><th>日時</th><th>全件</th><th>完了</th><th>保留</th><th>失敗</th><th></th></tr></thead><tbody>{jobs.map((j) => <tr><td>{j.created_at}</td><td>{j.total}</td><td>{j.done}</td><td>{j.held}</td><td>{j.failed}</td><td><a class="secondary small" href={`/admin/import/${j.id}`}>開く</a></td></tr>)}</tbody></table></div>
    </Page>));
});
admin.post('/admin/import', async (c) => {
  const f = await c.req.parseBody(); const file = f.file;
  if (!(file instanceof File)) return go(c, '/admin/import', undefined, 'ファイルを選択してください');
  if (file.size > 1_000_000) return go(c, '/admin/import', undefined, 'ファイルが大きすぎます(1MBまで)');
  const rows = parseCsv(await file.text()); if (rows.length < 2) return go(c, '/admin/import', undefined, 'データ行がありません');
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const ci = head.findIndex((h) => ['管理番号', 'control', 'control_number', 'id'].includes(h)), ii = head.findIndex((h) => ['isbn', 'isbn13'].includes(h));
  if (ci < 0 || ii < 0) return go(c, '/admin/import', undefined, '見出し行に「管理番号」と「ISBN」の列が必要です');
  const data = rows.slice(1); if (data.length > IMPORT_MAX_ROWS) return go(c, '/admin/import', undefined, `1回の取り込みは${IMPORT_MAX_ROWS}行までです。ファイルを分けてください`);
  const jid = uuid(), u = c.get('user')!;
  await c.env.DB.prepare('INSERT INTO import_jobs(id,created_by,total) VALUES(?,?,?)').bind(jid, u.id, data.length).run();
  const seen = new Set<number>(); const stmts: D1PreparedStatement[] = []; let held = 0, failed = 0;
  // 検証: 形式・CSV内重複・既存所蔵との競合
  const existing = new Map<number, boolean>();
  const nums = data.map((r) => parseControl(r[ci] ?? '')).filter((x): x is number => !!x);
  for (let i = 0; i < nums.length; i += 90) { const ch = nums.slice(i, i + 90); const q = await c.env.DB.prepare(`SELECT control_number n, manifestation_id m FROM items WHERE control_number IN (${ch.map(() => '?').join(',')})`).bind(...ch).all<{ n: number; m: string | null }>(); q.results.forEach((x) => existing.set(x.n, !!x.m)); }
  data.forEach((r, i) => {
    const n = parseControl(r[ci] ?? ''), isbn = normalizeIsbn(r[ii] ?? ''); let state = 'pending', msg: string | null = null;
    if (!n) { state = 'failed'; msg = '管理番号の形式が不正です'; failed++; }
    else if (!isbn) { state = 'failed'; msg = 'ISBNが不正です(桁数/チェックディジット)'; failed++; }
    else if (seen.has(n)) { state = 'held'; msg = 'CSV内で管理番号が重複しています'; held++; }
    else if (existing.get(n)) { state = 'held'; msg = '既存の所蔵と管理番号が競合しています(既存は変更しません)'; held++; }
    if (n) seen.add(n);
    stmts.push(c.env.DB.prepare('INSERT INTO import_rows(job_id,line_no,control_number,isbn,state,message) VALUES(?,?,?,?,?,?)').bind(jid, i + 2, n, isbn, state, msg));
  });
  for (let i = 0; i < stmts.length; i += 50) await c.env.DB.batch(stmts.slice(i, i + 50));
  await c.env.DB.prepare('UPDATE import_jobs SET held=?, failed=? WHERE id=?').bind(held, failed, jid).run();
  await audit(c.env.DB, u, 'import_start', jid, { rows: data.length }); return c.redirect('/admin/import/' + jid);
});
admin.get('/admin/import/:id', async (c) => {
  const id = c.req.param('id'), csrf = c.get('csrf');
  const j = await c.env.DB.prepare('SELECT * FROM import_jobs WHERE id=?').bind(id).first<any>(); if (!j) return c.text('not found', 404);
  const rows = (await c.env.DB.prepare("SELECT * FROM import_rows WHERE job_id=? ORDER BY CASE state WHEN 'held' THEN 0 WHEN 'failed' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END, line_no LIMIT ?").bind(id, IMPORT_SHOW_ROWS).all<any>()).results;
  // 表は一部の行だけなので、残りの有無は全行から数える
  const pending = !!await c.env.DB.prepare("SELECT 1 FROM import_rows WHERE job_id=? AND state='pending' LIMIT 1").bind(id).first();
  return AL(c, 'CSV一括登録', (
    <Page><p class="sans"><a href="/admin/import" style="text-decoration:underline">← CSV一括登録</a></p><h1 class="pt">取り込みジョブ</h1>
      <div class="box sans" id="job" data-job={id} data-csrf={csrf} data-pending={pending ? '1' : '0'}><div id="progress">全{j.total}件 / 完了{j.done} / 保留{j.held} / 失敗{j.failed}</div>
        <progress id="bar" max={j.total} value={j.done + j.held + j.failed} style="width:100%"></progress>
        {pending && <button class="primary" id="runBtn" type="button">登録を実行(分割処理)</button>}
        <div id="runMsg" class="muted" role="status"></div></div>
      {j.total > rows.length && <p class="muted sans">{j.total}件のうち{rows.length}件を表示しています(保留・失敗の行が先頭です)。</p>}
      <div class="tablewrap"><table class="t"><thead><tr><th>行</th><th>管理番号</th><th>ISBN</th><th>状態</th><th>メッセージ</th><th></th></tr></thead><tbody>
        {rows.map((r) => <tr><td>{r.line_no}</td><td>{r.control_number ? formatControl(r.control_number) : ''}</td><td>{r.isbn ?? ''}</td><td>{r.state === 'done' ? <span class="badge">完了</span> : r.state === 'held' ? <span class="badge loan">保留</span> : r.state === 'failed' ? <span class="badge bad">失敗</span> : <span class="badge gray">待機</span>}</td><td>{r.message ?? ''}</td>
          <td>{r.state === 'held' && <form method="post" action={`/admin/import/${id}/resolve`} class="hrow"><Csrf token={csrf} /><input type="hidden" name="row" value={r.id} /><input type="text" name="number" placeholder="新しい番号(空欄=自動)" style="width:160px" aria-label="新しい管理番号" /><button class="secondary small" type="submit">番号を変更</button></form>}</td></tr>)}</tbody></table></div>
    </Page>), ['/import.js']);
});
admin.post('/admin/import/:id/resolve', async (c) => {
  const id = c.req.param('id'), f = await c.req.parseBody(), db = c.env.DB;
  const row = await db.prepare("SELECT id FROM import_rows WHERE id=? AND job_id=? AND state='held'").bind(Number(f.row), id).first(); if (!row) return go(c, '/admin/import/' + id, undefined, '保留行が見つかりません');
  let n: number;
  const manual = String(f.number ?? '').trim();
  if (manual) { const p = parseControl(manual); if (!p) return go(c, '/admin/import/' + id, undefined, '管理番号の形式が不正です'); n = p;
    const ex = await db.prepare('SELECT manifestation_id m FROM items WHERE control_number=?').bind(n).first<{ m: string | null }>(); const dupRow = await db.prepare("SELECT 1 FROM import_rows WHERE job_id=? AND control_number=? AND id<>? AND state IN ('pending','done')").bind(id, n, Number(f.row)).first();
    if (ex?.m || dupRow) return go(c, '/admin/import/' + id, undefined, `${formatControl(n)} も使用済みです`); }
  else n = (await allocateControlNumbers(db, 1))[0];
  await db.batch([db.prepare("UPDATE import_rows SET control_number=?, state='pending', message='新しい番号に変更' WHERE id=?").bind(n, Number(f.row)), db.prepare("UPDATE import_jobs SET held=held-1 WHERE id=?").bind(id)]);
  return go(c, '/admin/import/' + id, `${formatControl(n)} に変更しました。「登録を実行」で続行できます`);
});
/** 分割実行: 1回あたり LOOKUP_BATCH_MAX 行まで(外部通信は最大21回、D1の問い合わせは無料枠の1,000回に対して100回前後) */
admin.post('/admin/api/import/:id/step', async (c) => {
  const id = c.req.param('id'), db = c.env.DB;
  const rows = (await db.prepare("SELECT * FROM import_rows WHERE job_id=? AND state='pending' ORDER BY line_no LIMIT ?").bind(id, LOOKUP_BATCH_MAX).all<any>()).results;
  const found = await prefetchBooks(db, c.env.GOOGLE_BOOKS_API_KEY, rows.map((r) => r.isbn));
  for (const r of rows) {
    try {
      let mid = (await db.prepare('SELECT id FROM manifestations WHERE isbn13=?').bind(r.isbn).first<{ id: string }>())?.id ?? null;
      if (!mid) { const b = found.has(r.isbn) ? found.get(r.isbn)!.data : await lookupIsbn(r.isbn, [], c.env.GOOGLE_BOOKS_API_KEY); if (!b) { await db.prepare("UPDATE import_rows SET state='failed', message=? WHERE id=?").bind('書誌を取得できませんでした(後で書誌・所蔵管理から手入力登録できます)', r.id).run(); await db.prepare('UPDATE import_jobs SET failed=failed+1 WHERE id=?').bind(id).run(); continue; } mid = await upsertManifestation(db, b); }
      // 前回の実行が途中で切れて所蔵だけ作られていた行は、そのまま完了にする
      const made = await db.prepare('SELECT 1 FROM items WHERE control_number=? AND manifestation_id=?').bind(r.control_number, mid).first();
      const res = made ? { ok: true as const } : await registerItem(db, mid, r.control_number, null, null);
      if (res.ok) { await db.prepare("UPDATE import_rows SET state='done', message=NULL WHERE id=?").bind(r.id).run(); await db.prepare('UPDATE import_jobs SET done=done+1 WHERE id=?').bind(id).run(); }
      else { await db.prepare("UPDATE import_rows SET state='held', message=? WHERE id=?").bind(res.error, r.id).run(); await db.prepare('UPDATE import_jobs SET held=held+1 WHERE id=?').bind(id).run(); }
    } catch (e) { await db.prepare("UPDATE import_rows SET state='failed', message=? WHERE id=?").bind(String(e instanceof Error ? e.message : e).slice(0, 200), r.id).run(); await db.prepare('UPDATE import_jobs SET failed=failed+1 WHERE id=?').bind(id).run(); }
  }
  const j = await db.prepare('SELECT total,done,held,failed FROM import_jobs WHERE id=?').bind(id).first<any>();
  const left = await db.prepare("SELECT COUNT(*) n FROM import_rows WHERE job_id=? AND state='pending'").bind(id).first<{ n: number }>();
  return c.json({ ok: true, ...j, pending: left?.n ?? 0 });
});

admin.get('/admin/audit', async (c) => {
  const rows = (await c.env.DB.prepare('SELECT a.created_at,a.action,a.target,a.detail,u.display_name FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 200').all<any>()).results;
  return AL(c, '監査ログ', <Page><h1 class="pt">監査ログ</h1><div class="tablewrap"><table class="t"><thead><tr><th>日時(UTC)</th><th>実行者</th><th>操作</th><th>対象</th><th>詳細</th></tr></thead><tbody>{rows.map((r) => <tr><td>{r.created_at}</td><td>{r.display_name ?? ''}</td><td>{r.action}</td><td>{String(r.target ?? '').slice(0, 40)}</td><td class="muted">{String(r.detail ?? '').slice(0, 120)}</td></tr>)}</tbody></table></div></Page>);
});

// ================= 登録ミスの取り消し =================
admin.post('/admin/items/:n/unregister', async (c) => {
  const n = Number(c.req.param('n')), r = await removeCopy(c.env.DB, n);
  if (!r.ok) return go(c, '/admin/items/' + formatControl(n), undefined, r.error);
  await audit(c.env.DB, c.get('user'), 'unregister_copy', String(n), { title: r.title });
  return go(c, r.bookDeleted ? '/admin/register' : '/admin/books/' + r.mid, `${formatControl(n)} の登録を取り消しました(番号は未登録のしおりに戻りました)`);
});
admin.post('/admin/books/:id/delete', async (c) => {
  const id = c.req.param('id'), r = await removeBook(c.env.DB, id);
  if (!r.ok) return go(c, '/admin/books/' + id, undefined, r.error);
  await audit(c.env.DB, c.get('user'), 'manifestation_delete', id, { title: r.title });
  return go(c, '/admin/catalog', `「${r.title}」の登録を削除しました`);
});

// ================= 国立国会図書館への接続確認 =================
// サーバー(Workers)からは断られても、管理者のブラウザからなら取得できるかを確かめる
const CHECK_ISBN = '9784140887028';
admin.get('/admin/ndl-check', (c) => AL(c, '接続確認', (
  <Page narrow><h1 class="pt">国立国会図書館への接続確認</h1><p class="sans"><a href="/admin/catalog" style="text-decoration:underline">← 書籍一覧</a></p>
    <div class="box sans"><p style="margin-top:0">同じ本(ISBN {CHECK_ISBN})を、サーバーからはAPIの種類と名乗り方を変えて7回、この端末からは1回問い合わせます。30秒ほどかかります。</p>
      <button type="button" class="primary" id="ndlCheckGo" data-isbn={CHECK_ISBN}>確認する</button>
      <p id="ndlServer" role="status" style="white-space:pre-line;overflow-wrap:anywhere"></p><p id="ndlBrowser" role="status"></p></div></Page>), ['/ndlcheck.js']));
// 名乗り方(User-Agentなど)で結果が変わるかを調べる。ブラウザを装う値は使わない
const NDL_API = 'https://ndlsearch.ndl.go.jp/api/';
const NDL_OPENSEARCH = `${NDL_API}opensearch?isbn=${CHECK_ISBN}&dpid=iss-ndl-opac&cnt=5`;
const NDL_SRU = `${NDL_API}sru?operation=searchRetrieve&version=1.2&recordSchema=dcndl&recordPacking=xml&onlyBib=true&maximumRecords=5&query=${encodeURIComponent(`isbn="${CHECK_ISBN}" AND dpid="iss-ndl-opac"`)}`;
const NDL_UA = { 'user-agent': 'Home-OPAC/1.0 (+https://github.com/Haru-1293/Home-OPAC)' };
const NDL_PROBES: [string, Record<string, string>, string?][] = [
  ['今の名乗り', { 'user-agent': 'MyLibraryOPAC/1.0 (personal library; contact: owner)', accept: '*/*' }],
  ['連絡先URL付きの名乗り', { 'user-agent': 'Home-OPAC/1.0 (+https://github.com/Haru-1293/Home-OPAC)', accept: 'application/rss+xml, application/xml;q=0.9', 'accept-language': 'ja' }],
  ['名乗りなし', {}],
  ['SRU(連絡先URL付きの名乗り)', NDL_UA, NDL_SRU],
  ['SRU(名乗りなし)', {}, NDL_SRU],
];
admin.post('/admin/api/ndl-check', async (c) => {
  const lines: string[] = [];
  // この端末のUser-Agentを引き継ぐ。中継していることが分かるよう、アプリ名も添える
  const passed = { 'user-agent': `${(c.req.header('user-agent') ?? '').slice(0, 300)} ${NDL_UA['user-agent']}`.trim(), 'accept-language': c.req.header('accept-language') ?? 'ja' };
  const probes: typeof NDL_PROBES = [...NDL_PROBES, ['端末のUser-Agentを引き継ぐ(OpenSearch)', passed], ['端末のUser-Agentを引き継ぐ(SRU)', passed, NDL_SRU]];
  for (const [name, headers, url = NDL_OPENSEARCH] of probes) {
    if (lines.length) await new Promise((r) => setTimeout(r, 1500)); // 続けざまに問い合わせない
    try {
      const r = await fetch(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(20_000) });
      const text = await r.text(), found = text.includes('539.091');
      const body = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
      // 失敗のときは、どこが断っているかの手がかりも出す
      lines.push(r.ok ? `${name}: 応答あり(HTTP 200。分類番号は${found ? '含まれています' : `見つかりません: ${body}`})` : `${name}: HTTP ${r.status}(server: ${r.headers.get('server') ?? '-'} / retry-after: ${r.headers.get('retry-after') ?? '-'})${body}`);
    } catch (e) { lines.push(`${name}: ${(e as Error).name === 'TimeoutError' ? '時間切れ' : '接続失敗'}`); }
  }
  // このサーバーがどこから問い合わせているか
  try {
    const t = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace', { signal: AbortSignal.timeout(5_000) })).text();
    lines.unshift(`サーバーの場所: ${/^loc=(.*)$/m.exec(t)?.[1] ?? '?'} / ${/^colo=(.*)$/m.exec(t)?.[1] ?? '?'}`);
  } catch { /* 表示できなくても確認は続ける */ }
  return c.json({ ok: true, result: '\n' + lines.join('\n') });
});

// ================= バックアップ =================
admin.get('/admin/backup', (c) => AL(c, 'バックアップ', (
  <Page narrow><h1 class="pt">バックアップと復元</h1><p class="sans"><a href="/admin" style="text-decoration:underline">← 管理機能</a></p>
    <div class="box sans"><h2>バックアップを保存</h2><p class="muted">蔵書・棚・貸出・予約・利用者・設定などをまとめて1つのファイルにします。利用者のメールアドレスなどが含まれるので、他の人に渡さないでください。</p>
      <a class="primary" href="/admin/backup/download" download>ダウンロード</a></div>
    <div class="box sans"><h2>バックアップから復元</h2><p class="muted">今のデータは消えて、ファイルの内容に置き換わります。先に今の状態を保存しておくことをおすすめします。メール送信アカウントは、保存時と同じ SECRET_KEY でないと使えません。</p>
      <form method="post" action="/admin/backup/restore" enctype="multipart/form-data" class="stack" data-confirm="今のデータをすべて置き換えます。よろしいですか?"><Csrf token={c.get('csrf')} />
        <label class="f">バックアップファイル(.json)<input type="file" name="file" accept=".json,application/json" required /></label>
        <label class="f">確認のため「復元」と入力<input type="text" name="word" required autocomplete="off" /></label>
        <div><button class="danger" type="submit">復元する</button></div></form></div>
  </Page>), ['/app.js']));
admin.get('/admin/backup/download', async (c) => {
  const data = await exportBackup(c.env.DB);
  await audit(c.env.DB, c.get('user'), 'backup_download');
  return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="home-opac-${jstDate()}.json"` } });
});
admin.post('/admin/backup/restore', async (c) => {
  const f = await c.req.parseBody(), file = f.file, u = c.get('user')!;
  const fail = (e: string) => go(c, '/admin/backup', undefined, e);
  if (String(f.word ?? '').trim() !== '復元') return fail('確認欄に「復元」と入力してください');
  if (!(file instanceof File) || !file.size) return fail('ファイルを選択してください');
  if (file.size > 20_000_000) return fail('ファイルが大きすぎます(20MBまで)');
  try {
    const n = await restoreBackup(c.env.DB, await file.text(), { id: u.id, sessionHash: c.get('sessionHash')! });
    await audit(c.env.DB, u, 'backup_restore', undefined, n);
    return go(c, '/admin/backup', `復元しました(本 ${n.manifestations}件、冊子 ${n.items}件、利用者 ${n.users}人)`);
  } catch (e) { if (e instanceof RestoreError) return fail(e.message); throw e; }
});

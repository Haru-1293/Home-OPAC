import type { SessionUser } from '../env';
import type { BookCard, LoanRow } from '../lib/demo';
import { hash, spineColor } from '../lib/demo';
import { formatControl } from '../lib/control';

export const NDC_LABELS = ['総記', '哲学', '歴史', '社会科学', '自然科学', '技術', '産業', '芸術', '言語', '文学'];
export interface HomeData {
  user: SessionUser | null; csrf: string; appName: string;
  news: BookCard[]; my: { loans: number; resv: number; ready: number } | null; loans: LoanRow[];
  ndc: { digit: string; label: string; count: number }[]; totalBooks: number; demo: boolean;
}

/** 背表紙: 書名は縦書き。貸出中の本は棚に空きとして残す */
function Spine({ b, demo }: { b: BookCard; demo: boolean }) {
  const h = hash(b.title), out = b.avail <= 0;
  const w = 40 + (h % 5) * 6, ht = 214 + ((h >> 3) % 5) * 12;
  const style = `--w:${w}px;--h:${ht}px;--c:${spineColor(b.title)}`;
  const href = demo ? '#' : `/books/${b.id}`;
  return (
    <a class={`spine${out ? ' out' : ''}`} href={href} style={style} data-title={b.title} data-author={b.authors} data-cover={b.cover} data-href={href} data-state={out ? '貸出中' : '棚にあります'}>
      <span class="sp-t">{b.title}</span><span class="sp-a">{b.authors}</span>
      {out && <span class="sp-slip">貸出中</span>}
    </a>
  );
}

const Row = ({ href, t, s }: { href: string; t: string; s: string }) => <a class="drawer-item" href={href}><strong>{t}</strong><small>{s}</small></a>;

export function HomeView({ d }: { d: HomeData }) {
  const { user, my } = d;
  const rows: BookCard[][] = [];
  for (let i = 0; i < d.news.length; i += 6) rows.push(d.news.slice(i, i + 6));
  return (<>
    <section class="room">
      <div class="room-head">
        <form class="shelf-search" method="get" action="/catalog" role="search">
          <input name="q" aria-label="蔵書検索" placeholder="書名・著者・ISBNで探す" required />
          <button type="submit">探す</button>
        </form>
        <p class="room-count">蔵書 {d.totalBooks.toLocaleString('ja-JP')} 冊{user ? <>。<a href="/catalog?sort=new">新しく入った本</a>から並べています</> : <>。ログインなしで検索できます</>}</p>
      </div>
      {d.news.length === 0 ? <p class="room-empty">まだ本が登録されていません。管理者が本を登録すると、ここに並びます。</p> : (
        <div class="shelves" data-shelves>
          {rows.map((r) => <div class="shelf"><div class="books">{r.map((b) => <Spine b={b} demo={d.demo} />)}</div><div class="plank" aria-hidden="true"></div></div>)}
        </div>)}
      <aside class="info" data-info aria-live="polite">
        <div class="info-empty">背表紙にふれると、表紙と貸出の状況が出ます。</div>
        <div class="info-body" hidden>
          <img class="info-cover" alt="" width="84" height="120" />
          <div><a class="info-title" href="#"></a><div class="info-author"></div><div class="info-state"></div></div>
        </div>
      </aside>
      <nav class="ndc-labels" aria-label="分類から探す">
        {d.ndc.map((n) => <a href={`/catalog?ndc=${n.digit}`}><span>{n.label}</span><small>{n.count}</small></a>)}
      </nav>
    </section>

    <div class="wrap home-lower">
      {!user && <section class="guest"><div><h2>貸出や予約はログインして</h2><p>予約・貸出状況の確認にはログインが必要です。</p></div><a class="primary sans" href="/login">ログイン</a></section>}
      {user && my && (<>
        <section class="slips" aria-label="あなたの貸出">
          <h2 class="section-title">{user.role === 'admin' ? '管理者の貸出カード' : 'あなたの貸出'}</h2>
          <div class="slip-row">
            {d.loans.length === 0 && <p class="muted">いま借りている本はありません。</p>}
            {d.loans.map((l) => <div class={`slip${l.overdue ? ' late' : ''}`}><span class="slip-no">{l.control}</span><strong>{l.title}</strong><span class="slip-due">{l.overdue ? '期限を過ぎています' : `返却 ${l.due}`}</span></div>)}
          </div>
          <p class="slip-links"><a href="/my-library#loans">貸出中 {my.loans} 冊</a><a href="/my-library#reservations">予約 {my.resv} 件{my.ready > 0 ? `(受取可能 ${my.ready})` : ''}</a><a href="/my-library#card">貸出カード</a><a href="/my-library#wishlist">気になった本</a></p>
        </section>
        {user.role === 'admin' && (<section class="drawer"><h2 class="section-title">図書室の管理</h2><div class="drawer-grid">
          <Row href="/admin/circulation" t="貸出・返却・延長" s="利用者カードと資料を連続読み取り" /><Row href="/admin/catalog" t="書誌・所蔵管理" s="ISBN登録・CSV一括登録・除籍" /><Row href="/admin/bookmarks" t="管理しおり" s="管理番号の発行・一括印刷" />
          <Row href="/admin/locate" t="資料の所在確認" s="管理コードから棚・段を確認" /><Row href="/admin/shelves" t="棚の追加・編集" s="棚種・棚番・段数" /><Row href="/admin/invites" t="招待" s="利用者コード・管理者招待" />
          <Row href="/admin/users" t="利用者管理" s="利用者情報と権限の管理" /><Row href="/admin/mail" t="メール配信" s="Gmail・Microsoft・SMTPから送信" /><Row href="/admin/settings" t="設定" s="貸出期間・登録方式" />
        </div></section>)}
      </>)}
    </div>
  </>);
}
export { formatControl };

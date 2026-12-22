import type { SessionUser } from '../env';
import type { BookCard, LoanRow } from '../lib/demo';
import { formatControl } from '../lib/control';

export const NDC_LABELS = ['総記', '哲学', '歴史', '社会科学', '自然科学', '技術', '産業', '芸術', '言語', '文学'];
export interface HomeData {
  user: SessionUser | null; csrf: string; appName: string;
  news: BookCard[]; my: { loans: number; resv: number; ready: number } | null; loans: LoanRow[];
  ndc: { digit: string; label: string; count: number }[]; totalBooks: number; demo: boolean;
}

const Story = ({ href, n, label, on }: { href: string; n: string | number; label: string; on?: boolean }) => (
  <a class={`story${on ? ' on' : ''}`} href={href}><span class="ring"><span class="face">{n}</span></span><small>{label}</small></a>);
const Cell = ({ href, t, s }: { href: string; t: string; s: string }) => <a class="cell" href={href}><span class="cell-t"><strong>{t}</strong><small>{s}</small></span><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg></a>;

/** スマホアプリの作法(上に検索、ストーリー、横スクロール、リストセル、下タブ)で組んだトップ */
export function HomeView({ d }: { d: HomeData }) {
  const { user, my } = d;
  const href = (b: BookCard) => (d.demo ? '#' : `/books/${b.id}`);
  return (<div class="app">
    <header class="app-head">
      <div class="who">{user ? <span class="avatar" aria-hidden="true">{(user.displayName || '利')[0]}</span> : <span class="avatar guest" aria-hidden="true">図</span>}
        <div><strong>{user ? `${user.displayName || 'あなた'}さんの図書室` : d.appName}</strong><small>{user ? (user.role === 'admin' ? '管理者' : '一般利用者') : '蔵書をさがす・借りる'}</small></div></div>
    </header>
    <form class="pill" method="get" action="/catalog" role="search">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4" /></svg>
      <input name="q" aria-label="蔵書検索" placeholder="書名・著者・ISBN" required />
    </form>

    <div class="stories" role="list">
      {user && my ? (<>
        <Story href="/my-library#reservations" n={my.ready} label="受取可能" on={my.ready > 0} />
        <Story href="/my-library#loans" n={my.loans} label="貸出中" on={d.loans.some((l) => l.overdue)} />
        <Story href="/my-library#reservations" n={my.resv} label="予約" />
        <Story href="/catalog?sort=new" n="新" label="新着" on />
        <Story href="/my-library#wishlist" n="♡" label="気になる" />
      </>) : (<>
        <Story href="/catalog?sort=new" n="新" label="新着" on />
        <Story href="/catalog" n={d.totalBooks} label="全蔵書" />
        {d.ndc.filter((n) => n.count > 0).sort((a, b) => b.count - a.count).slice(0, 3).map((n) => <Story href={`/catalog?ndc=${n.digit}`} n={n.digit} label={n.label} />)}
      </>)}
    </div>

    {!user && <a class="login-card" href="/login"><span><strong>ログインして借りる</strong><small>予約と貸出の状況を確認できます</small></span><span class="btn">ログイン</span></a>}

    {user && d.loans.length > 0 && (<section class="blk">
      <h2>借りている本</h2>
      <div class="cells">{d.loans.map((l) => (
        <a class="loan-cell" href="/my-library#loans"><img src={l.cover} alt="" width="44" height="62" /><span class="cell-t"><strong>{l.title}</strong><small>{l.control}</small></span><span class={`due${l.overdue ? ' late' : ''}`}>{l.overdue ? '期限超過' : `${l.due.slice(5).replace('-', '/')}まで`}</span></a>))}</div>
    </section>)}

    <section class="blk">
      <div class="blk-h"><h2>新しく入った本</h2><a href="/catalog?sort=new">すべて見る</a></div>
      {d.news.length === 0 ? <p class="empty">まだ本が登録されていません。</p> : (
        <div class="hscroll">{d.news.map((b) => (
          <a class="bk" href={href(b)}><span class="bk-cover"><img src={b.cover} alt="" loading="lazy" width="120" height="170" />{b.avail <= 0 && <i class="bk-tag">貸出中</i>}</span><strong>{b.title}</strong><small>{b.authors}</small></a>))}</div>)}
    </section>

    <section class="blk">
      <h2>分類からさがす</h2>
      <div class="chips">{d.ndc.map((n) => <a class="chip" href={`/catalog?ndc=${n.digit}`}>{n.label}<small>{n.count}</small></a>)}</div>
    </section>

    {user?.role === 'admin' && (<section class="blk">
      <h2>図書室の管理</h2>
      <div class="cells grouped">
        <Cell href="/admin/circulation" t="貸出・返却・延長" s="カードと資料を連続読み取り" /><Cell href="/admin/catalog" t="書誌・所蔵管理" s="ISBN登録・CSV・除籍" /><Cell href="/admin/bookmarks" t="管理しおり" s="管理番号の発行・印刷" />
        <Cell href="/admin/locate" t="資料の所在確認" s="管理コードから棚・段を確認" /><Cell href="/admin/shelves" t="棚の追加・編集" s="棚種・棚番・段数" /><Cell href="/admin/invites" t="招待" s="利用者コード・管理者招待" />
        <Cell href="/admin/users" t="利用者管理" s="情報と権限" /><Cell href="/admin/mail" t="メール配信" s="Gmail・Microsoft・SMTP" /><Cell href="/admin/settings" t="設定" s="貸出期間・登録方式" />
      </div>
    </section>)}
  </div>);
}
export { formatControl };

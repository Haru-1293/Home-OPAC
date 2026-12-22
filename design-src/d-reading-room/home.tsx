import type { SessionUser } from '../env';
import type { BookCard, LoanRow } from '../lib/demo';
import { formatControl } from '../lib/control';

export const NDC_LABELS = ['総記', '哲学', '歴史', '社会科学', '自然科学', '技術', '産業', '芸術', '言語', '文学'];
export interface HomeData {
  user: SessionUser | null; csrf: string; appName: string;
  news: BookCard[]; my: { loans: number; resv: number; ready: number } | null; loans: LoanRow[];
  ndc: { digit: string; label: string; count: number }[]; totalBooks: number; demo: boolean;
}

const Adm = ({ href, t, s }: { href: string; t: string; s: string }) => <a class="adm" href={href}><strong>{t}</strong><small>{s}</small></a>;

/** 夜の閲覧室: 暗い部屋に灯りが一つ。検索のまわりだけ明るく、本の表紙を大きく見せる */
export function HomeView({ d }: { d: HomeData }) {
  const { user, my } = d;
  const href = (b: BookCard) => (d.demo ? '#' : `/books/${b.id}`);
  return (<>
    <section class="lamp" data-lamp>
      <div class="lamp-in">
        <h1>今夜は、どの一冊を。</h1>
        <form class="lamp-search" method="get" action="/catalog" role="search">
          <input name="q" aria-label="蔵書検索" placeholder="書名・著者・ISBN" required />
          <button type="submit">さがす</button>
        </form>
        <p class="lamp-sub">蔵書 {d.totalBooks.toLocaleString('ja-JP')} 冊{!user && <> ／ <a href="/login">ログインして借りる</a></>}</p>
      </div>
    </section>

    <div class="desk">
      {user && my && (<section class="onDesk">
        <h2>机の上</h2>
        <div class="desk-row">
          {d.loans.length === 0 && <p class="muted">いま借りている本はありません。</p>}
          {d.loans.map((l) => (
            <a class={`desk-book${l.overdue ? ' late' : ''}`} href="/my-library#loans"><img src={l.cover} alt="" width="64" height="90" /><span><strong>{l.title}</strong><small>{l.overdue ? '返却期限を過ぎています' : `${l.due} までに返却`}</small></span></a>))}
        </div>
        <p class="desk-links"><a href="/my-library#loans">貸出中 {my.loans}冊</a><a href="/my-library#reservations">予約 {my.resv}件{my.ready > 0 && <b>受取可能 {my.ready}</b>}</a><a href="/my-library#card">貸出カード</a><a href="/my-library#wishlist">気になった本</a></p>
      </section>)}

      <section>
        <div class="sec-h"><h2>新しく入った本</h2><a href="/catalog?sort=new">一覧で見る</a></div>
        {d.news.length === 0 ? <p class="muted">まだ本が登録されていません。</p> : (
          <div class="covers">{d.news.map((b) => (
            <a class="cv" href={href(b)}><span class="cv-img"><img src={b.cover} alt="" loading="lazy" width="150" height="212" /></span><strong>{b.title}</strong><small>{b.authors}</small><em class={b.avail > 0 ? '' : 'out'}>{b.avail > 0 ? '棚にあります' : '貸出中'}</em></a>))}</div>)}
      </section>

      <nav class="shelf-nav" aria-label="分類から探す">
        <h2>分類から</h2>
        <div>{d.ndc.map((n) => <a href={`/catalog?ndc=${n.digit}`}>{n.label}<small>{n.count}</small></a>)}</div>
      </nav>

      {user?.role === 'admin' && (<section class="admin-blk">
        <h2>図書室の管理</h2>
        <div class="adm-grid">
          <Adm href="/admin/circulation" t="貸出・返却・延長" s="カードと資料を連続読み取り" /><Adm href="/admin/catalog" t="書誌・所蔵管理" s="ISBN登録・CSV・除籍" /><Adm href="/admin/bookmarks" t="管理しおり" s="管理番号の発行・印刷" />
          <Adm href="/admin/locate" t="資料の所在確認" s="管理コードから棚・段を確認" /><Adm href="/admin/shelves" t="棚の追加・編集" s="棚種・棚番・段数" /><Adm href="/admin/invites" t="招待" s="利用者コード・管理者招待" />
          <Adm href="/admin/users" t="利用者管理" s="情報と権限" /><Adm href="/admin/mail" t="メール配信" s="Gmail・Microsoft・SMTP" /><Adm href="/admin/settings" t="設定" s="貸出期間・登録方式" />
        </div>
      </section>)}
    </div>
  </>);
}
export { formatControl };

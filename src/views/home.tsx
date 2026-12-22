import type { SessionUser } from '../env';
import type { BookCard, LoanRow } from '../lib/demo';
import { formatControl } from '../lib/control';

export const NDC_LABELS = ['総記', '哲学', '歴史', '社会科学', '自然科学', '技術', '産業', '芸術', '言語', '文学'];
export interface HomeData {
  user: SessionUser | null; csrf: string; appName: string;
  news: BookCard[]; my: { loans: number; resv: number; ready: number } | null; loans: LoanRow[];
  ndc: { digit: string; label: string; count: number }[]; totalBooks: number; demo: boolean;
}
const T = ({ href, t, s }: { href: string; t: string; s: string }) => <a class="tile" href={href}><strong>{t}</strong><small>{s}</small><span class="arrow">→</span></a>;

/** トップページ本体。デザイン案ごとにこのファイルと layout.tsx / design.css を差し替える */
export function HomeView({ d }: { d: HomeData }) {
  const { user, my } = d;
  return (<>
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
        <div class="two"><section class="box"><h2>貸出中の資料</h2><ul class="list">{d.loans.length === 0 && <li class="muted">貸出中の資料はありません。</li>}
          {d.loans.map((l) => <li><span>{l.title}<br /><span class="muted">{l.control} / 返却期限:{l.due}</span></span><span class={`badge ${l.overdue ? 'bad' : 'loan'}`}>{l.overdue ? '期限超過' : '貸出中'}</span></li>)}</ul></section>
          <section class="box"><h2>お知らせ</h2><ul class="list">{my.ready > 0 && <li>受取可能な予約が {my.ready} 件あります。</li>}<li>返却期限や予約の通知をここに表示します。</li></ul></section></div>
      </>)}
      <h2 class="section-title">新着資料</h2>
      {d.news.length === 0 ? <p class="sans muted">まだ資料が登録されていません。</p> : d.news.map((r) => (
        <div class="result"><a href={d.demo ? '#' : `/books/${r.id}`}><img class="cover" src={r.cover} alt="" loading="lazy" width="84" height="120" /></a>
          <div><h3><a href={d.demo ? '#' : `/books/${r.id}`}>{r.title}</a></h3><div class="meta">{r.authors}{r.publisher ? ` / ${r.publisher}` : ''}</div></div>
          <div class="sans">{r.avail > 0 ? <span class="badge">貸出可能</span> : <span class="badge loan">貸出中</span>}</div></div>))}
    </div></>);
}
export { formatControl };

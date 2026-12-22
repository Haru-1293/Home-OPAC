import type { SessionUser } from '../env';
import type { BookCard, LoanRow } from '../lib/demo';
import { formatControl } from '../lib/control';

export const NDC_LABELS = ['総記', '哲学', '歴史', '社会科学', '自然科学', '技術', '産業', '芸術', '言語', '文学'];
export interface HomeData {
  user: SessionUser | null; csrf: string; appName: string;
  news: BookCard[]; my: { loans: number; resv: number; ready: number } | null; loans: LoanRow[];
  ndc: { digit: string; label: string; count: number }[]; totalBooks: number; demo: boolean;
}

const Admin = ({ href, t, s }: { href: string; t: string; s: string }) => <a class="adm" href={href}><strong>{t}</strong><small>{s}</small></a>;

/** 日本十進分類(0〜9)がそのまま目次になるトップ */
export function HomeView({ d }: { d: HomeData }) {
  const { user, my } = d;
  const max = Math.max(1, ...d.ndc.map((n) => n.count));
  return (<>
    <section class="cat-top">
      <div class="cat-lead">
        <h1>{d.totalBooks.toLocaleString('ja-JP')}冊の中から、<br />探す。</h1>
        <form class="cat-search" method="get" action="/catalog" role="search">
          <input name="q" aria-label="蔵書検索" placeholder="書名・著者・ISBN" required />
          <button type="submit">検索</button>
        </form>
        <p class="cat-sub"><a href="/catalog?sort=new">新着順に見る</a><a href="/catalog">すべての蔵書</a>{!user && <a href="/login">ログイン</a>}</p>
      </div>
      <nav class="cat-index" aria-label="分類から探す(日本十進分類)">
        {d.ndc.map((n) => (
          <a class="cls" href={`/catalog?ndc=${n.digit}`} style={`--r:${(n.count / max).toFixed(3)}`}>
            <span class="cls-d">{n.digit}</span><span class="cls-l">{n.label}</span><span class="cls-n">{n.count}<small>冊</small></span><i class="cls-bar" aria-hidden="true"></i>
          </a>))}
      </nav>
    </section>

    <div class="cat-wrap">
      {user && my && (<section class="cat-me">
        <h2>{user.role === 'admin' ? '管理者のマイライブラリ' : 'マイライブラリ'}</h2>
        <dl class="cat-stats">
          <a href="/my-library#loans"><dt>貸出中</dt><dd>{my.loans}</dd></a>
          <a href="/my-library#reservations"><dt>予約</dt><dd>{my.resv}</dd></a>
          <a href="/my-library#reservations" class={my.ready ? 'hot' : ''}><dt>受取可能</dt><dd>{my.ready}</dd></a>
          <a href="/my-library#card"><dt>貸出カード</dt><dd class="txt">表示</dd></a>
        </dl>
        {d.loans.length > 0 && <table class="cat-loans"><tbody>{d.loans.map((l) => <tr class={l.overdue ? 'late' : ''}><td class="no">{l.control}</td><td>{l.title}</td><td class="due">{l.overdue ? '期限超過 ' : '返却 '}{l.due}</td></tr>)}</tbody></table>}
        {user.role === 'admin' && <div class="cat-admin"><h2>図書室の管理</h2><div class="adm-grid">
          <Admin href="/admin/circulation" t="貸出・返却・延長" s="カードと資料を連続読み取り" /><Admin href="/admin/catalog" t="書誌・所蔵管理" s="ISBN登録・CSV・除籍" /><Admin href="/admin/bookmarks" t="管理しおり" s="管理番号の発行・印刷" />
          <Admin href="/admin/locate" t="資料の所在確認" s="管理コードから棚・段を確認" /><Admin href="/admin/shelves" t="棚の追加・編集" s="棚種・棚番・段数" /><Admin href="/admin/invites" t="招待" s="利用者コード・管理者招待" />
          <Admin href="/admin/users" t="利用者管理" s="情報と権限" /><Admin href="/admin/mail" t="メール配信" s="Gmail・Microsoft・SMTP" /><Admin href="/admin/settings" t="設定" s="貸出期間・登録方式" />
        </div></div>}
      </section>)}

      <section class="cat-new">
        <h2>新しく入った本</h2>
        {d.news.length === 0 ? <p class="muted">まだ本が登録されていません。</p> : (
          <ul class="new-list">{d.news.map((b) => (
            <li><a href={d.demo ? '#' : `/books/${b.id}`}><img src={b.cover} alt="" loading="lazy" width="36" height="52" /><span class="nt">{b.title}</span><span class="na">{b.authors}</span><span class={`ns${b.avail > 0 ? '' : ' out'}`}>{b.avail > 0 ? '貸出可' : '貸出中'}</span></a></li>))}</ul>)}
      </section>
    </div>
  </>);
}
export { formatControl };

import type { SessionUser } from '../env';
import { formatControl } from '../lib/control';
import { jstDate } from '../lib/db';
import { ADMIN_MENU } from './adminMenu';
import { Icon } from './icons';

export const NDC_LABELS = ['総記', '哲学', '歴史', '社会科学', '自然科学', '技術', '産業', '芸術', '言語', '文学'];
export interface HomeData {
  user: SessionUser | null;
  news: { id: string; title: string; authors: string; avail: number }[];
  my: { loans: number; resv: number; ready: number } | null;
  overdue: { control_number: number; title: string | null; due_date: string }[];
  notices: { tag: string; body: string; created_at: string }[];
  ndc: { d: number; label: string; count: number }[];
  total: number; maxLoans: number; loanDays: number; maxRenewals: number;
}
const TABS = [['', 'すべて'], ['title', '書名'], ['author', '著者'], ['isbn', 'ISBN'], ['ndc', '分類']];

export function HomeView({ d }: { d: HomeData }) {
  const { user, my } = d, admin = user?.role === 'admin';
  const card = (title: string) => <div class="card-header fw-semibold">{title}</div>;
  const link = (href: string, label: string, n: number) => <a class="list-group-item list-group-item-action d-flex justify-content-between" href={href}>{label}<span class="badge text-bg-primary">{n}</span></a>;
  return (
    <div class="container py-3 py-md-4">
      <form class="card card-body mb-4 search-card" method="get" action="/catalog" role="search">
        <div class="ftabs" role="radiogroup" aria-label="検索する項目">
          {TABS.map(([v, l], i) => <label><input type="radio" name="f" value={v} checked={i === 0} /><span>{l}</span></label>)}
        </div>
        <div class="input-group input-group-lg"><input class="form-control" id="q" type="search" name="q" enterkeyhint="search" aria-label="検索語" placeholder="書名、著者、ISBNなど" required /><button class="btn btn-primary px-4" type="submit">検索</button></div>
        <div class="mt-2 small"><a href="/catalog">詳細検索</a><span class="text-body-secondary ms-3">蔵書 {d.total.toLocaleString('ja-JP')}冊</span></div>
      </form>
      <div class="home-cols">
        <div class="home-main">
          <section class="o-new">
            <h2 class="h5">新着図書</h2>
            {d.news.length === 0 ? <p class="text-body-secondary">まだ本が登録されていません。</p> : (
              <div class="list-group newlist">{d.news.map((b) => (
                <a class="list-group-item list-group-item-action d-flex gap-3 align-items-center" href={`/books/${b.id}`}>
                  <img src={`/cover/${b.id}`} alt="" width="40" height="56" loading="lazy" />
                  <span class="flex-grow-1 min-w-0"><span class="d-block fw-semibold">{b.title}</span><span class="small text-body-secondary">{b.authors}</span></span>
                  <span class={`badge ${b.avail > 0 ? 'text-bg-success' : 'text-bg-secondary'}`}>{b.avail > 0 ? '貸出可' : '貸出中'}</span>
                </a>))}</div>)}
            <p class="mt-2 mb-0 small"><a href="/catalog?sort=new">新着をすべて見る</a></p>
          </section>
        </div>
        <div class="home-side">
          {d.overdue.length > 0 && <div class="alert alert-danger py-2 small o-alert" role="alert">{d.overdue.map((o) => <div>「{o.title ?? formatControl(o.control_number)}」の返却期限({o.due_date})を過ぎています。</div>)}</div>}
          {user && my && (<div class="card o-my">{card('マイライブラリ')}<div class="list-group list-group-flush mylist">
            {link('/my-library#loans', '貸出中', my.loans)}{link('/my-library#reservations', '予約', my.resv)}{link('/my-library#reservations', '受取可能', my.ready)}
          </div></div>)}
          {!user && (<div class="card card-body o-my small"><p class="mb-2">予約や貸出状況の確認にはログインが必要です。検索はログインなしで使えます。</p><a class="btn btn-primary" href="/login">ログイン</a></div>)}
          {admin && (<>
            <div class="card o-admin d-none d-md-flex">{card('管理メニュー')}<div class="list-group list-group-flush">{ADMIN_MENU.map((m) => <a class="list-group-item list-group-item-action" href={m.href}>{m.t}</a>)}</div></div>
            <nav class="m-admin o-admin d-md-none" aria-label="管理メニュー"><h2 class="h6 fw-bold">管理メニュー</h2><div>{ADMIN_MENU.map((m) => <a href={m.href}><Icon n={m.icon} size={24} /><span>{m.t}</span></a>)}</div></nav>
          </>)}
          {d.notices.length > 0 && (<div class="card o-news">{card('お知らせ')}<ul class="list-group list-group-flush">{d.notices.map((n) => (
            <li class="list-group-item"><span class="small text-body-secondary">{jstDate(new Date(n.created_at.replace(' ', 'T') + 'Z'))}</span> <span class="badge text-bg-light border">{n.tag}</span><br />{n.body}</li>))}</ul></div>)}
          <div class="card o-class">{card('分類から探す')}<div class="list-group list-group-flush classes">{d.ndc.map((n) => (
            <a class="list-group-item list-group-item-action d-flex justify-content-between" href={`/catalog?ndc=${n.d}`}><span>{n.d} {n.label}</span><span class="text-body-secondary">{n.count}</span></a>))}</div></div>
          <div class="card o-guide" id="guide">{card('利用案内')}<div class="card-body small">貸出期間は{d.loanDays}日間、貸出は{d.maxLoans}冊までです。延長は{d.maxRenewals}回までできます(予約が入っている本は延長できません)。</div></div>
        </div>
      </div>
    </div>
  );
}

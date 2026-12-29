import type { Child } from 'hono/jsx';
import type { SessionUser } from '../env';
import { Icon, type IconName } from './icons';
import { ADMIN_MENU } from './adminMenu';
import { logoUrl, hasCustomLogo } from '../lib/logo';

export interface LayoutProps { title: string; user: SessionUser | null; csrf: string; active?: 'home' | 'catalog' | 'my' | 'admin' | ''; ok?: string; err?: string; scripts?: string[]; children?: Child; appName?: string; noHeader?: boolean }
export const Csrf = ({ token }: { token: string }) => <input type="hidden" name="_csrf" value={token} />;

const Tab = ({ href, icon, label, on }: { href: string; icon: IconName; label: string; on?: boolean }) => (
  <a href={href} aria-current={on ? 'page' : undefined}><Icon n={icon} /><span>{label}</span></a>
);

export function Layout(p: LayoutProps) {
  const name = p.appName || '私の図書室', u = p.user, admin = u?.role === 'admin';
  const nav = (href: string, label: string, on: boolean) => <li class="nav-item"><a class={`nav-link${on ? ' active' : ''}`} href={href} aria-current={on ? 'page' : undefined}>{label}</a></li>;
  return (
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
        <title>{p.title} | {name}</title>
        <meta name="csrf" content={p.csrf} />
        <meta name="theme-color" content="#1f4e79" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content={name} />
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="icon" href={logoUrl()} type={hasCustomLogo() ? 'image/png' : 'image/svg+xml'} />
        <link rel="apple-touch-icon" href={hasCustomLogo() ? logoUrl() : '/icons/apple-touch-icon.png'} />
        <link rel="stylesheet" href="/vendor/bootstrap.min.css" />
        <link rel="stylesheet" href="/style.css" />
      </head>
      <body>
        <header class="site noprint">
          <nav class="navbar navbar-expand-lg navbar-dark" aria-label="メイン">
            <div class="container">
              <a class="navbar-brand" href="/"><img src={logoUrl()} alt="" width="32" height="32" /><span>{name}</span></a>
              <ul class="navbar-nav me-auto d-none d-lg-flex">
                {nav('/', 'ホーム', p.active === 'home')}
                {nav('/catalog', '蔵書検索', p.active === 'catalog')}
                {nav('/catalog?sort=new', '新着', false)}
                {nav('/#guide', '利用案内', false)}
                {u && nav('/my-library', 'マイライブラリ', p.active === 'my')}
                {admin && (
                  <li class="nav-item dropdown">
                    <a class={`nav-link dropdown-toggle${p.active === 'admin' ? ' active' : ''}`} href="/admin" role="button" data-bs-toggle="dropdown" aria-expanded="false">管理</a>
                    <ul class="dropdown-menu"><li><a class="dropdown-item" href="/admin">管理トップ</a></li>{ADMIN_MENU.map((m) => <li><a class="dropdown-item" href={m.href}>{m.t}</a></li>)}</ul>
                  </li>
                )}
              </ul>
              <div class="account">
                {u ? (<>
                  <a class="bell" href="/notices" aria-label={u.unread ? `通知(未読${u.unread}件)` : '通知'}><Icon n="bell" />{u.unread ? <b>{u.unread > 99 ? '99+' : u.unread}</b> : null}</a>
                  <span class="navbar-text d-none d-sm-inline">{u.displayName || 'アカウント'}</span>
                  <form method="post" action="/logout" class="m-0"><Csrf token={p.csrf} /><button class="btn btn-outline-light btn-sm" type="submit">ログアウト</button></form>
                </>) : (<a class="btn btn-outline-light btn-sm" href="/login">ログイン</a>)}
              </div>
            </div>
          </nav>
        </header>
        <main id="top">
          {p.ok && <div class="flash ok" role="status">{p.ok}</div>}
          {p.err && <div class="flash err" role="alert">{p.err}</div>}
          {p.children}
        </main>
        <footer class="site noprint">{name} 蔵書検索・貸出管理システム<br />書誌情報: openBD、国立国会図書館サーチAPI(CC BY)、Google Books<br />分類名: 日本十進分類法 新訂9版(日本図書館協会、CC BY)</footer>
        <nav class="tabbar noprint" aria-label="主な操作">
          <Tab href="/" icon="house" label="ホーム" on={p.active === 'home'} />
          <Tab href="/catalog?adv=1" icon="search" label="さがす" on={p.active === 'catalog'} />
          {u ? (<>
            <Tab href="/my-library" icon="book-marked" label="マイ本棚" on={p.active === 'my'} />
            <Tab href="/my-library#card" icon="id-card" label="貸出カード" />
            {admin && <Tab href="/admin" icon="shield-check" label="管理" on={p.active === 'admin'} />}
          </>) : (<>
            <Tab href="/catalog?sort=new" icon="book-open" label="新着" />
            <Tab href="/#guide" icon="info" label="利用案内" />
            <Tab href="/login" icon="log-in" label="ログイン" />
          </>)}
        </nav>
        {admin && <script src="/vendor/bootstrap.bundle.min.js" defer></script>}
        {(p.scripts || []).map((s) => <script src={s} defer></script>)}
        <script src="/nav.js" defer></script>
      </body>
    </html>
  );
}
export const Page = ({ children, narrow }: { children?: Child; narrow?: boolean }) => <div class="page" style={narrow ? 'max-width:760px' : undefined}>{children}</div>;
export const clip = (s: string | null | undefined, n: number) => (s && s.length > n ? s.slice(0, n) + '…' : s ?? '');
export const fmtDate = (s: string | null | undefined) => (s ? s.slice(0, 10) : '');
export function statusBadge(status: string) {
  if (status === 'available') return <span class="badge">貸出可能</span>;
  if (status === 'on_loan') return <span class="badge loan">貸出中</span>;
  return <span class="badge gray">除籍</span>;
}

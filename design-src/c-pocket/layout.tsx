import type { Child } from 'hono/jsx';
import type { SessionUser } from '../env';

export interface LayoutProps { title: string; user: SessionUser | null; csrf: string; active?: 'catalog' | 'my' | 'admin' | ''; ok?: string; err?: string; scripts?: string[]; children?: Child; appName?: string; noHeader?: boolean }
export const Csrf = ({ token }: { token: string }) => <input type="hidden" name="_csrf" value={token} />;


const Ico = ({ n }: { n: 'home' | 'search' | 'shelf' | 'card' | 'admin' | 'login' }) => {
  const d: Record<string, string> = {
    home: 'M4 11l8-7 8 7v9a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
    search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
    shelf: 'M5 3h4v18H5zM11 3h4v18h-4zM17.5 4.5l3.5 1-4 15-3.5-1z',
    card: 'M3 6h18v12H3zM3 10h18M7 15h4',
    admin: 'M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6zM9 12l2 2 4-4',
    login: 'M10 4h8v16h-8M4 12h11M11 8l4 4-4 4',
  };
  return <svg class="ti" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={d[n]} /></svg>;
};

export function Layout(p: LayoutProps) {
  const isHome = p.title === 'ホーム';
  const name = p.appName || '私の図書室';
  return (
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>{p.title} | {name}</title>
        <meta name="csrf" content={p.csrf} />
        <link rel="stylesheet" href="/style.css" />
        <link rel="stylesheet" href="/design.css" />
      </head>
      <body>
        <header class="site noprint">
          <div class="top">
            <a class="brand" href="/">{name}<small>PERSONAL LIBRARY</small></a>
            <nav class="main" aria-label="メイン">
              <a href="/catalog" aria-current={p.active === 'catalog' ? 'page' : undefined}>蔵書検索</a>
              {p.user && <a href="/my-library" aria-current={p.active === 'my' ? 'page' : undefined}>マイライブラリ</a>}
              {p.user?.role === 'admin' && <a href="/admin" aria-current={p.active === 'admin' ? 'page' : undefined}>管理機能</a>}
              {p.user ? (
                <form method="post" action="/logout" style="margin:0"><Csrf token={p.csrf} /><button class="profile" type="submit" title="ログアウト">{p.user.displayName || 'アカウント'}　ログアウト</button></form>
              ) : (<a class="profile" href="/login">ログイン</a>)}
            </nav>
          </div>
        </header>
        <main id="top">
          {p.ok && <div class="flash ok" role="status">{p.ok}</div>}
          {p.err && <div class="flash err" role="alert">{p.err}</div>}
          {p.children}
        </main>
        <footer class="site noprint">{name}　　蔵書検索・貸出管理システム</footer>
        <nav class="tabbar noprint" aria-label="タブ">
          <a href="/" aria-current={isHome ? 'page' : undefined}><Ico n="home" /><span>ホーム</span></a>
          <a href="/catalog" aria-current={p.active === 'catalog' ? 'page' : undefined}><Ico n="search" /><span>さがす</span></a>
          {p.user ? <a href="/my-library" aria-current={p.active === 'my' ? 'page' : undefined}><Ico n="shelf" /><span>マイ本棚</span></a> : <a href="/login"><Ico n="login" /><span>ログイン</span></a>}
          {p.user && <a href="/my-library#card"><Ico n="card" /><span>貸出カード</span></a>}
          {p.user?.role === 'admin' && <a href="/admin" aria-current={p.active === 'admin' ? 'page' : undefined}><Ico n="admin" /><span>管理</span></a>}
        </nav>
        {(p.scripts || []).map((s) => <script src={s} defer></script>)}
        <script src="/design.js" defer></script>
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

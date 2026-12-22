import type { Child } from 'hono/jsx';
import type { SessionUser } from '../env';

export interface LayoutProps { title: string; user: SessionUser | null; csrf: string; active?: 'catalog' | 'my' | 'admin' | ''; ok?: string; err?: string; scripts?: string[]; children?: Child; appName?: string; noHeader?: boolean }
export const Csrf = ({ token }: { token: string }) => <input type="hidden" name="_csrf" value={token} />;

export function Layout(p: LayoutProps) {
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

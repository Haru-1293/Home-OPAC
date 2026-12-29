/** 通知の一覧。開いた時点で既読にする */
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { Layout, Page } from '../views/layout';
import { requireUser } from '../middleware';

export const notices = new Hono<AppEnv>();
const jst = (s: string) => new Date(Date.parse(s.replace(' ', 'T') + 'Z') + 9 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');

/** 図書館から全員に向けたもの(お知らせ、全員への配信)と、本人あてのもの */
const LIBRARY = "kind IN ('announcement','broadcast')";
const TABS = [['me', 'あなたへのお知らせ', `NOT ${LIBRARY}`], ['library', '図書館からのお知らせ', LIBRARY]] as const;

notices.get('/notices', requireUser, async (c) => {
  const u = c.get('user')!, db = c.env.DB;
  const n = await db.prepare(`SELECT COUNT(*) total, COALESCE(SUM(${LIBRARY}),0) library FROM notifications WHERE user_id=? AND read_at IS NULL`).bind(u.id).first<{ total: number; library: number }>();
  const unread = { me: (n?.total ?? 0) - (n?.library ?? 0), library: n?.library ?? 0 };
  // 指定がなければ、未読が図書館からのものだけのときはそちらを開く
  const tab = TABS.find((x) => x[0] === c.req.query('t')) ?? TABS[!unread.me && unread.library ? 1 : 0];
  const rows = (await db.prepare(`SELECT id,title,body,link,created_at,read_at FROM notifications WHERE user_id=? AND ${tab[2]} ORDER BY created_at DESC, id DESC LIMIT 100`).bind(u.id).all<{ id: number; title: string; body: string; link: string | null; created_at: string; read_at: string | null }>()).results;
  // 開いたタブの分だけ既読にする
  if (unread[tab[0]]) await db.prepare(`UPDATE notifications SET read_at=datetime('now') WHERE user_id=? AND read_at IS NULL AND ${tab[2]}`).bind(u.id).run();
  const left = (n?.total ?? 0) - unread[tab[0]];
  return c.html(<Layout title="通知" user={{ ...u, unread: left }} csrf={c.get('csrf')} appName={c.env.APP_NAME} ok={c.get('flash')?.ok} err={c.get('flash')?.err}>
    <Page narrow><h1 class="pt">通知</h1>
      <nav class="ntabs" aria-label="通知の種類">{TABS.map(([v, l]) => <a href={`/notices?t=${v}`} aria-current={tab[0] === v ? 'page' : undefined}>{l}{v !== tab[0] && unread[v] ? <b>{unread[v]}</b> : null}</a>)}</nav>
      {rows.length === 0 && <p class="sans muted">{tab[1]}はありません。</p>}
      <ul class="notices">{rows.map((n) => <li class={n.read_at ? undefined : 'unread'}>
        <p class="ntitle">{!n.read_at && <span class="badge">新着</span>} <strong>{n.title}</strong></p>
        <p class="nbody">{n.body}</p>
        <p class="ntime">{jst(n.created_at)}{n.link && <a href={n.link}>開く</a>}</p></li>)}</ul>
    </Page></Layout>);
});

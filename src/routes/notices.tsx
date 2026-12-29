/** 通知の一覧。開いた時点で既読にする */
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { Layout, Page } from '../views/layout';
import { requireUser } from '../middleware';

export const notices = new Hono<AppEnv>();
const jst = (s: string) => new Date(Date.parse(s.replace(' ', 'T') + 'Z') + 9 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');

notices.get('/notices', requireUser, async (c) => {
  const u = c.get('user')!, db = c.env.DB;
  const rows = (await db.prepare('SELECT id,title,body,link,created_at,read_at FROM notifications WHERE user_id=? ORDER BY created_at DESC, id DESC LIMIT 100').bind(u.id).all<{ id: number; title: string; body: string; link: string | null; created_at: string; read_at: string | null }>()).results;
  if (u.unread) await db.prepare("UPDATE notifications SET read_at=datetime('now') WHERE user_id=? AND read_at IS NULL").bind(u.id).run();
  return c.html(<Layout title="通知" user={{ ...u, unread: 0 }} csrf={c.get('csrf')} appName={c.env.APP_NAME} ok={c.get('flash')?.ok} err={c.get('flash')?.err}>
    <Page narrow><h1 class="pt">通知</h1>
      {rows.length === 0 && <p class="sans muted">通知はありません。</p>}
      <ul class="notices">{rows.map((n) => <li class={n.read_at ? undefined : 'unread'}>
        <p class="ntitle">{!n.read_at && <span class="badge">新着</span>} <strong>{n.title}</strong></p>
        <p class="nbody">{n.body}</p>
        <p class="ntime">{jst(n.created_at)}{n.link && <a href={n.link}>開く</a>}</p></li>)}</ul>
    </Page></Layout>);
});

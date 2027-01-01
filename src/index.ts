import { Hono, type MiddlewareHandler } from 'hono';
import type { AppEnv, Bindings } from './env';
import { sessionMw, csrfMw } from './middleware';
import { flashMw } from './lib/flash';
import { limitMw } from './lib/ratelimit';
import { pub } from './routes/public';
import { member } from './routes/member';
import { passkey } from './routes/passkey';
import { admin } from './routes/admin';
import { admin2 } from './routes/admin2';
import { sendDueNotices, runMailJobs } from './lib/notify';
import { requests } from './routes/requests';
import { notices } from './routes/notices';
import { mailTemplates } from './routes/mailTemplates';
import { pruneNotices } from './lib/notices';
import { markArrived, notifyArrived } from './lib/requests';

const app = new Hono<AppEnv>();
app.use('*', sessionMw);
app.use('*', limitMw);
app.use('*', flashMw);
app.use('*', csrfMw);
// 本の登録・返却・予約の取り消しなど、どの経路の操作のあとも、入荷と予約の順番を調べて知らせる
const afterChange: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const u = c.get('user'), path = new URL(c.req.url).pathname;
  if (c.req.method !== 'POST' || !u || (path.startsWith('/admin') && u.role !== 'admin')) return;
  try {
    if (u.role === 'admin') { const ids = await markArrived(c.env.DB); await notifyArrived(c.env, ids); }
    // 本の情報を外部に問い合わせる操作では通信回数の上限があるので、送信はCronに任せる
    const heavy = /register|import|ndc/.test(path);
    c.executionCtx.waitUntil(runMailJobs(c.env, heavy ? 0 : 5).catch((e) => console.error('通知に失敗', e)));
  } catch (e) { console.error('入荷の判定に失敗', e); }
};
app.use('/admin/*', afterChange);
app.use('/my-library/reservations/*', afterChange);
app.route('/', pub);
app.route('/', member);
app.route('/', passkey);
app.route('/', admin);
app.route('/', admin2);
app.route('/', requests);
app.route('/', notices);
app.route('/', mailTemplates);
app.notFound((c) => c.text('ページが見つかりません', 404));
app.onError((err, c) => { console.error('unhandled', err); return c.text('サーバーエラーが発生しました', 500); });

export default {
  fetch: app.fetch,
  // 5分ごとに送信待ちのメールを送る。毎日9:00(JST)の回は期限の通知も作る。wrangler.toml の [triggers] を参照
  async scheduled(e: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    const t = new Date(e.scheduledTime), daily = t.getUTCHours() === 0 && t.getUTCMinutes() === 0;
    ctx.waitUntil((async () => { if (daily) { await sendDueNotices(env); await pruneNotices(env.DB); } await runMailJobs(env, 10); })());
  },
};

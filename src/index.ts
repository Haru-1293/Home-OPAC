import { Hono } from 'hono';
import type { AppEnv, Bindings } from './env';
import { sessionMw, csrfMw } from './middleware';
import { flashMw } from './lib/flash';
import { limitMw } from './lib/ratelimit';
import { pub } from './routes/public';
import { member } from './routes/member';
import { passkey } from './routes/passkey';
import { admin } from './routes/admin';
import { admin2 } from './routes/admin2';
import { sendDueNotices } from './lib/notify';
import { requests } from './routes/requests';
import { markArrived, notifyArrived } from './lib/requests';

const app = new Hono<AppEnv>();
app.use('*', sessionMw);
app.use('*', limitMw);
app.use('*', flashMw);
app.use('*', csrfMw);
// 管理者の操作(本の登録・CSV取り込みなど、どの経路でも)のあとに、リクエストされた本が入ったかを調べる
app.use('/admin/*', async (c, next) => {
  await next();
  if (c.req.method !== 'POST' || c.get('user')?.role !== 'admin') return;
  try { const ids = await markArrived(c.env.DB); if (ids.length) c.executionCtx.waitUntil(notifyArrived(c.env, ids)); }
  catch (e) { console.error('入荷の判定に失敗', e); }
});
app.route('/', pub);
app.route('/', member);
app.route('/', passkey);
app.route('/', admin);
app.route('/', admin2);
app.route('/', requests);
app.notFound((c) => c.text('ページが見つかりません', 404));
app.onError((err, c) => { console.error('unhandled', err); return c.text('サーバーエラーが発生しました', 500); });

export default {
  fetch: app.fetch,
  // 毎日9:00(JST)に期限通知。wrangler.toml の [triggers] を参照
  async scheduled(_e: ScheduledController, env: Bindings, ctx: ExecutionContext) { ctx.waitUntil(sendDueNotices(env)); },
};

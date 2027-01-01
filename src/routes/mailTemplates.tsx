/** 自動メールの件名・本文・フッターの編集と、プレビュー */
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { Page, Csrf } from '../views/layout';
import { BodyEditor, PreviewArea } from '../views/bodyEditor';
import { AL, go } from './admin';
import { requireAdmin } from '../middleware';
import { audit, getSetting, setSetting } from '../lib/db';
import { DEFAULT_FOOTER, wrapMail } from '../lib/mailHtml';
import { TEMPLATES, VAR_LABELS, fillMail, isTemplateKind, loadTemplate, templateKey, type TemplateKind } from '../lib/mailTemplates';
import { mailFrame, sendLogged } from '../lib/mail';
import { siteUrl } from '../lib/notify';

export const mailTemplates = new Hono<AppEnv>();
mailTemplates.use('/admin/*', requireAdmin);

const sample = (app: string) => ({ name: '山田 花子', title: '銀河鉄道の夜', number: 'B000123', date: '2027-01-15', requester: '山田 花子', authors: '宮沢賢治', isbn: '9784101092058', memo: '文庫版を希望します', app });

mailTemplates.get('/admin/mail/auto', async (c) => {
  const db = c.env.DB, csrf = c.get('csrf');
  const list = [];
  for (const [kind, d] of Object.entries(TEMPLATES)) list.push({ kind, ...d, now: await loadTemplate(db, kind as TemplateKind) });
  const footer = await getSetting(db, 'mail_footer'), weekly = (await getSetting(db, 'overdue_mail')) === 'weekly';
  return AL(c, '自動メール', (
    <Page narrow><h1 class="pt">自動メール</h1><p class="sans"><a href="/admin/mail" style="text-decoration:underline">← メール配信</a></p>
      <ul class="list sans">{list.map((t) => <li><span><strong>{t.label}</strong>{t.now.custom && <span class="badge">編集済み</span>}<br /><span class="muted">{t.when} / {t.now.subject}</span></span><a class="secondary small" href={`/admin/mail/auto/${t.kind}`}>編集</a></li>)}</ul>
      <div class="box sans" style="margin-top:14px"><h2>共通の設定</h2><form method="post" action="/admin/mail/auto" class="stack" style="max-width:none"><Csrf token={csrf} />
        <label class="f">フッターの文章(すべてのメールの下部に入ります)<textarea name="footer" rows={3} maxlength={500}>{footer || DEFAULT_FOOTER}</textarea></label>
        <label class="f">期限超過のお知らせ<select name="overdue"><option value="daily" selected={!weekly}>返すまで毎朝送る</option><option value="weekly" selected={weekly}>超過の翌日から週1回</option></select></label>
        <div><button class="primary" type="submit">保存</button></div></form></div>
    </Page>));
});
mailTemplates.post('/admin/mail/auto', async (c) => {
  const f = await c.req.parseBody(), footer = String(f.footer ?? '').trim().slice(0, 500);
  await setSetting(c.env.DB, 'mail_footer', footer === DEFAULT_FOOTER ? '' : footer);
  await setSetting(c.env.DB, 'overdue_mail', f.overdue === 'weekly' ? 'weekly' : 'daily');
  await audit(c.env.DB, c.get('user'), 'mail_settings');
  return go(c, '/admin/mail/auto', '保存しました');
});

mailTemplates.get('/admin/mail/auto/:kind', async (c) => {
  const kind = c.req.param('kind'); if (!isTemplateKind(kind)) return c.notFound();
  const d = TEMPLATES[kind], t = await loadTemplate(c.env.DB, kind), csrf = c.get('csrf');
  return AL(c, d.label, (
    <Page narrow><h1 class="pt">{d.label}</h1><p class="sans"><a href="/admin/mail/auto" style="text-decoration:underline">← 自動メール</a></p>
      <div class="box sans"><form method="post" action={`/admin/mail/auto/${kind}`} class="stack" style="max-width:none"><Csrf token={csrf} />
        <p class="muted" style="margin:0">次の文字は、送るときに置き換わります: {d.vars.map((v) => <span class="varchip"><code>{`{{${v}}}`}</code> {VAR_LABELS[v]}</span>)}</p>
        <label class="f">件名<input type="text" name="subject" value={t.subject} maxlength={200} required /></label>
        <div class="f">本文(ヘッダーとフッターは自動で付きます)<BodyEditor value={t.body} mode={t.mode} format="html" /></div>
        <PreviewArea />
        <div class="hrow"><button class="primary" type="submit">保存</button><button class="secondary" type="submit" formaction={`/admin/mail/auto/${kind}/test`}>自分に送って確認</button></div></form>
        {t.custom && <form method="post" action={`/admin/mail/auto/${kind}/reset`} data-confirm="件名と本文を初期の内容に戻します。" style="margin-top:12px"><Csrf token={csrf} /><button class="danger small" type="submit">初期の内容に戻す</button></form>}</div>
    </Page>), ['/app.js', '/mailedit.js']);
});
mailTemplates.post('/admin/mail/auto/:kind', async (c) => {
  const kind = c.req.param('kind'); if (!isTemplateKind(kind)) return c.notFound();
  const f = await c.req.parseBody(), subject = String(f.subject ?? '').trim().slice(0, 200), body = String(f.body ?? '').trim(), back = `/admin/mail/auto/${kind}`;
  if (!subject || !body) return go(c, back, undefined, '件名と本文を入力してください');
  if (body.length > 10000) return go(c, back, undefined, '本文は1万文字までです');
  await setSetting(c.env.DB, templateKey(kind), JSON.stringify({ subject, body, mode: f.mode === 'html' ? 'html' : 'editor' }));
  await audit(c.env.DB, c.get('user'), 'mail_template_save', kind);
  return go(c, back, '保存しました');
});
mailTemplates.post('/admin/mail/auto/:kind/reset', async (c) => {
  const kind = c.req.param('kind'); if (!isTemplateKind(kind)) return c.notFound();
  await c.env.DB.prepare('DELETE FROM settings WHERE key=?').bind(templateKey(kind)).run();
  return go(c, `/admin/mail/auto/${kind}`, '初期の内容に戻しました');
});
// 入力中の内容を、見本の値で自分に送る(保存はしない)
mailTemplates.post('/admin/mail/auto/:kind/test', async (c) => {
  const kind = c.req.param('kind'); if (!isTemplateKind(kind)) return c.notFound();
  const f = await c.req.parseBody(), me = c.get('user')!, back = `/admin/mail/auto/${kind}`;
  if (!me.email) return go(c, back, undefined, 'あなたのメールアドレスが未登録です');
  const m = fillMail(String(f.subject ?? ''), String(f.body ?? '').slice(0, 10000), sample(c.env.APP_NAME), siteUrl(c.env));
  const r = await sendLogged(c.env, null, { to: [me.email], subject: '[確認] ' + m.subject, text: m.text, html: m.html }, 'test');
  return r.ok ? go(c, back, '確認用のメールを送りました(入力中の内容は、まだ保存していません)') : go(c, back, undefined, '送信失敗: ' + r.error);
});
mailTemplates.post('/admin/api/mail/preview', async (c) => {
  const f = await c.req.json<{ subject?: string; body?: string; format?: string }>().catch(() => ({} as { subject?: string; body?: string; format?: string }));
  const body = String(f.body ?? '').slice(0, 20000), vars = sample(c.env.APP_NAME);
  const m = f.format === 'html' ? fillMail(String(f.subject ?? ''), body, vars, siteUrl(c.env)) : fillMail(String(f.subject ?? ''), '<p>' + body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>') + '</p>', vars);
  return c.json({ ok: true, html: wrapMail(m.html, m.subject, await mailFrame(c.env)) });
});

import { describe, it, expect, vi } from 'vitest';
import { makeDb } from './d1shim';
import worker from '../src/index';
import { sha256Hex } from '../src/lib/crypto';
import { cleanHtml, htmlToText } from '../src/lib/mailHtml';
import { fillMail } from '../src/lib/mailTemplates';
import { sendDueNotices } from '../src/lib/notify';

vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
const ORIGIN = 'https://lib.example';

async function setup() {
  const { db, raw } = makeDb();
  const env: any = { DB: db, APP_NAME: 'テスト図書室', SECRET_KEY: 'test-secret-key-0123456789' };
  raw.exec(`INSERT INTO users(id,display_name,email,role,status,card_id) VALUES('adm','管理','adm@x.test','admin','active','UADM'),('mem','花子<b>','h@x.test','member','active','UMEM');
    INSERT INTO manifestations(id,title) VALUES('m1','本の一'); INSERT INTO items(id,control_number,manifestation_id,status) VALUES('a',1,'m1','on_loan');
    INSERT INTO loans(id,item_id,user_id,due_date) VALUES('l','a','mem','2027-01-10');`);
  for (const [sid, uid] of [['s', 'adm'], ['u', 'mem']] as const) raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,?,'tok','2999-01-01 00:00:00')").run(await sha256Hex(sid), uid);
  const call = (path: string, sid = 's', fields?: [string, string][]) => worker.fetch(new Request(ORIGIN + path, { method: fields ? 'POST' : 'GET', body: fields ? new URLSearchParams([['_csrf', 'tok'], ...fields]).toString() : undefined,
    headers: { cookie: 'sid=' + sid, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' } }), env, { waitUntil() {}, passThroughOnException() {} } as any);
  const notes = () => raw.prepare('SELECT title,body FROM notifications ORDER BY id').all() as any[];
  return { env, raw, call, notes };
}

describe('メール本文の安全化', () => {
  it('スクリプトやイベント属性、危ないリンクを残さない', () => {
    const h = cleanHtml('<p onclick="x()">a<script>alert(1)</script></p><img src=x onerror=alert(1)><a href="javascript:alert(1)">b</a><a href="&#106;avascript:1">c</a><p style="background:url(//e)">d<div><iframe src="//e"></iframe> 1<2');
    expect(h).not.toMatch(/script|onclick|onerror|javascript|iframe|url\(/i);
    expect(h).toContain('1&lt;2');
    expect(h.match(/<div/g)?.length).toBe(h.match(/<\/div>/g)?.length);
  });
  it('装飾を付け、テキスト版を作る', () => {
    const h = cleanHtml('<h2>見出し</h2><ul><li>一</li><li><a href="https://a.test/?x=1&amp;y=2">案内</a></li></ul>');
    expect(h).toContain('<h2 style=');
    expect(htmlToText(h)).toBe('見出し\n\n・一\n・案内 (https://a.test/?x=1&y=2)');
  });
  it('差し込む値はHTMLとして扱わない', () => {
    const m = fillMail('件名{{title}}', '<p>{{title}}</p>', { title: '<img src=x>' });
    expect(m.html).toContain('&lt;img src=x&gt;');
    expect(m.subject).toBe('件名<img src=x>');
  });
});

describe('自動メールの編集', () => {
  it('直した件名と本文が、通知とメールに使われる', async () => {
    const t = await setup();
    await t.call('/admin/mail/auto/overdue', 's', [['subject', '返してください: {{title}}'], ['body', '<p>{{name}} 様</p><p>期限は{{date}}でした。</p>'], ['mode', 'html']]);
    await sendDueNotices(t.env, '2027-01-11');
    expect(t.notes()).toEqual([{ title: '返してください: 本の一', body: '期限は2027-01-10でした。' }]);
    expect(await (await t.call('/admin/mail/auto')).text()).toContain('編集済み');
    await t.call('/admin/mail/auto/overdue/reset', 's', []);
    expect(await (await t.call('/admin/mail/auto')).text()).not.toContain('編集済み');
  });
  it('超過は返すまで毎朝知らせる(同じ日は1回)', async () => {
    const t = await setup();
    for (const d of ['2027-01-11', '2027-01-11', '2027-01-12', '2027-01-13']) await sendDueNotices(t.env, d);
    expect(t.notes()).toHaveLength(3);
  });
  it('プレビューは共通の枠に入る。利用者は開けない', async () => {
    const t = await setup();
    const post = (sid: string) => worker.fetch(new Request(ORIGIN + '/admin/api/mail/preview', { method: 'POST', body: JSON.stringify({ subject: '件', body: '<p>{{name}}</p>', format: 'html' }), headers: { cookie: 'sid=' + sid, origin: ORIGIN, 'x-csrf-token': 'tok', 'content-type': 'application/json' } }), t.env, { waitUntil() {}, passThroughOnException() {} } as any);
    const j = await (await post('s')).json() as any;
    expect(j.html).toContain('テスト図書室');
    expect(j.html).toContain('山田 花子');
    expect((await post('u')).status).toBe(403);
    expect((await t.call('/admin/mail/auto', 'u')).status).toBe(403);
  });
});

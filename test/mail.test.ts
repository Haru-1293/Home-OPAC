import { describe, it, expect, vi } from 'vitest';
import { makeDb } from './d1shim';
import worker from '../src/index';
import { sha256Hex } from '../src/lib/crypto';

const sent: { to: string; subject: string }[] = [];
/** 実際に送った通数ごとの内容 */
const wire: { to: string[]; bcc?: string[]; text?: string; html?: string }[] = [];
vi.mock('../src/lib/mail', async (orig) => {
  const real = await orig<typeof import('../src/lib/mail')>();
  return { ...real, deliver: async (_env: any, _s: string, m: any) => {
    wire.push(m);
    for (const to of m.bcc ?? m.to) sent.push({ to, subject: m.subject });
  } };
});
vi.mock('cloudflare:sockets', () => ({ connect: () => { throw new Error('no network'); } }));
import { sendDueNotices, runMailJobs } from '../src/lib/notify';

const ORIGIN = 'https://lib.example';
async function setup(account = true) {
  sent.length = 0; wire.length = 0;
  const { db, raw } = makeDb();
  const env: any = { DB: db, APP_NAME: 'テスト図書室', SECRET_KEY: 'test-secret-key-0123456789' };
  raw.exec(`INSERT INTO users(id,display_name,email,role,status,card_id) VALUES('adm','管理','adm@x.test','admin','active','UADM'),('mem','花子','hana@x.test','member','active','UMEM'),('oth','太郎',NULL,'member','active','UOTH'),('stop','停止','stop@x.test','member','suspended','USTP');
    INSERT INTO identities(id,user_id,iss,sub,provider) VALUES('i1','adm','iss','a','google'),('i2','mem','iss','m','google');
    INSERT INTO manifestations(id,title) VALUES('m1','本の一');
    INSERT INTO items(id,control_number,manifestation_id,status) VALUES('a',1,'m1','on_loan');`);
  if (account) raw.exec("INSERT INTO mail_accounts(id,label,kind,from_address,secret_enc,is_default) VALUES('acc','a','smtp','lib@x.test','x',1)");
  for (const [sid, uid] of [['s', 'adm'], ['u', 'mem']] as const) raw.prepare("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES(?,?,'tok','2999-01-01 00:00:00')").run(await sha256Hex(sid), uid);
  const jobs: Promise<unknown>[] = [];
  const call = async (path: string, sid = 's', fields?: [string, string][]) => {
    const r = await worker.fetch(new Request(ORIGIN + path, { method: fields ? 'POST' : 'GET', body: fields ? new URLSearchParams([['_csrf', 'tok'], ...fields]).toString() : undefined,
      headers: { cookie: 'sid=' + sid, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' } }), env, { waitUntil(p: Promise<unknown>) { jobs.push(p); }, passThroughOnException() {} } as any);
    await Promise.all(jobs.splice(0));
    return r;
  };
  const log = () => raw.prepare('SELECT to_address t,kind,status FROM mail_log ORDER BY id').all() as any[];
  return { env, raw, call, log };
}

describe('お知らせと個別のメール', () => {
  it('お知らせは、チェックを入れたときだけ有効な利用者に送る', async () => {
    const t = await setup();
    await t.call('/admin/news', 's', [['tag', 'お知らせ'], ['body', '掲示だけ']]);
    expect(t.log()).toHaveLength(0);
    await t.call('/admin/news', 's', [['tag', 'お知らせ'], ['body', '年末は休みです'], ['mail', '1']]);
    expect(sent.map((x) => x.to).sort()).toEqual(['adm@x.test', 'hana@x.test']);
    expect(t.log().every((x) => x.kind === 'announcement' && x.status === 'sent')).toBe(true);
  });
  it('選んだ利用者だけに送る', async () => {
    const t = await setup();
    expect(await (await t.call('/admin/mail?u=mem')).text()).toContain('hana@x.test');
    await t.call('/admin/mail/send', 's', [['audience', 'selected'], ['u', 'mem'], ['u', 'oth'], ['u', 'stop'], ['subject', '件名'], ['body', '{{name}}さん']]);
    expect(sent).toEqual([{ to: 'hana@x.test', subject: '件名' }]);
  });
  it('同じ内容はBccで1通にまとめる(To は送信元)', async () => {
    const t = await setup();
    const to = Array.from({ length: 120 }, (_, i) => `p${i}@x.test`).join(',');
    await t.call('/admin/mail/send', 's', [['audience', 'custom'], ['to', to], ['subject', '件名'], ['body', '本文']]);
    expect(wire.map((m) => m.bcc?.length)).toEqual([50, 50, 20]);
    expect(wire.every((m) => m.to.join() === 'lib@x.test')).toBe(true);
    expect(t.log().filter((x) => x.status === 'sent')).toHaveLength(120);
  });
  it('お知らせは1通にまとまる', async () => {
    const t = await setup();
    await t.call('/admin/news', 's', [['tag', 'お知らせ'], ['body', '休みます'], ['mail', '1']]);
    expect(wire).toHaveLength(1);
    expect(wire[0]!.bcc!.sort()).toEqual(['adm@x.test', 'hana@x.test']);
  });
  it('人ごとに違う内容が多いときは送信待ちにして分けて送る', async () => {
    const t = await setup();
    t.raw.exec(Array.from({ length: 23 }, (_, i) => `INSERT INTO users(id,display_name,email,card_id) VALUES('p${i}','人${i}','p${i}@x.test','UP${i}');`).join(''));
    await t.call('/admin/mail/send', 's', [['audience', 'all'], ['subject', '件名'], ['body', '{{name}}様']]);
    expect(t.log().filter((x) => x.status === 'sent').length).toBeLessThanOrEqual(10);
    for (let i = 0; i < 3; i++) await runMailJobs(t.env, 10);
    expect(t.log().filter((x) => x.status === 'sent')).toHaveLength(25);
    expect(new Set(sent.map((x) => x.to)).size).toBe(sent.length);
    expect(wire.every((m) => !m.bcc)).toBe(true);
  });
});

describe('HTMLメール', () => {
  it('テキストを安全にHTMLにして、SMTP以外だけ Bcc 行を書く', async () => {
    const { textToHtml, buildMime } = await vi.importActual<typeof import('../src/lib/mail')>('../src/lib/mail');
    const h = textToHtml('<b>x</b>\nhttps://a.test/?q=1&r=2\n\n次の段落', '件名', '図書室');
    expect(h).toContain('&lt;b&gt;x&lt;/b&gt;<br>');
    expect(h).toContain('<a href="https://a.test/?q=1&amp;r=2"');
    expect(h.match(/<p /g)).toHaveLength(2);
    const m = { from: 'lib@x.test', to: ['lib@x.test'], bcc: ['a@x.test', 'b@x.test'], subject: 's', text: 't', html: h };
    expect(buildMime(m, 'z', true)).toContain('Bcc: a@x.test,\r\n b@x.test');
    expect(buildMime(m, 'z')).not.toContain('a@x.test');
    expect(buildMime(m, 'z')).toContain('multipart/alternative');
  });
});

describe('サイト内の通知', () => {
  const notes = (t: Awaited<ReturnType<typeof setup>>) => t.raw.prepare('SELECT user_id u,kind,title,read_at r FROM notifications ORDER BY user_id,id').all() as any[];
  it('送信アカウントがなくても、お知らせと予約の順番が届く', async () => {
    const t = await setup(false);
    await t.call('/admin/news', 's', [['tag', '開室'], ['body', '年末は休みです']]);
    expect(notes(t).map((n) => n.u)).toEqual(['adm', 'mem', 'oth']);
    t.raw.exec("INSERT INTO reservations(id,manifestation_id,user_id) VALUES('r','m1','oth')");
    await t.call('/admin/books/m1/items', 's', [['control', '5']]);
    await runMailJobs(t.env, 10);
    expect(notes(t).filter((n) => n.kind === 'reservation_ready').map((n) => n.u)).toEqual(['oth']);
    expect(sent).toHaveLength(0);
  });
  it('ベルに未読数が出て、開くと既読になる(他人の通知は見えない)', async () => {
    const t = await setup(false);
    await t.call('/admin/mail/send', 's', [['audience', 'selected'], ['u', 'mem'], ['subject', '花子さんへ'], ['body', '{{name}}さん <b>']]);
    expect(await (await t.call('/', 'u')).text()).toContain('通知(未読1件)');
    const page = await (await t.call('/notices', 'u')).text();
    expect(page).toContain('花子さん &lt;b&gt;');
    expect(await (await t.call('/', 'u')).text()).not.toContain('未読');
    expect(await (await t.call('/notices')).text()).not.toContain('花子さんへ');
    expect((await t.call('/notices', 'none')).status).toBe(302);
  });
  it('あなたへと図書館からを分けて、開いた方だけ既読にする', async () => {
    const t = await setup(false);
    await t.call('/admin/news', 's', [['tag', 'お知らせ'], ['body', '全員向けの告知']]);
    await t.call('/admin/mail/send', 's', [['audience', 'selected'], ['u', 'mem'], ['subject', '花子さん宛'], ['body', '本文']]);
    await t.call('/admin/mail/send', 's', [['audience', 'all'], ['subject', '一斉配信'], ['body', '本文']]);
    const mine = await (await t.call('/notices', 'u')).text();
    expect(mine).toContain('花子さん宛');
    expect(mine).not.toContain('全員向けの告知');
    expect(mine).not.toContain('一斉配信');
    expect(mine).toContain('通知(未読2件)');
    const lib = await (await t.call('/notices?t=library', 'u')).text();
    expect(lib).toContain('全員向けの告知');
    expect(lib).toContain('一斉配信');
    expect(lib).not.toContain('花子さん宛');
    expect(lib).not.toContain('通知(未読');
  });
  it('お知らせを削除すると通知も消える', async () => {
    const t = await setup(false);
    await t.call('/admin/news', 's', [['tag', 'お知らせ'], ['body', '誤り']]);
    const id = (t.raw.prepare('SELECT id FROM announcements').get() as any).id;
    await t.call(`/admin/news/${id}/delete`, 's', []);
    expect(notes(t)).toHaveLength(0);
  });
  it('返却期限の通知は1回だけ', async () => {
    const t = await setup(false);
    t.raw.exec("INSERT INTO loans(id,item_id,user_id,due_date) VALUES('l','a','mem','2027-01-28')");
    await sendDueNotices(t.env, '2027-01-25'); await sendDueNotices(t.env, '2027-01-26');
    expect(notes(t).map((n) => n.kind)).toEqual(['due_reminder']);
  });
});

describe('予約の順番', () => {
  it('冊子を追加して順番が回ると1回だけ知らせる', async () => {
    const t = await setup();
    t.raw.exec("INSERT INTO reservations(id,manifestation_id,user_id) VALUES('r','m1','mem')");
    await t.call('/admin/books/m1/items', 's', [['control', '5']]);
    await runMailJobs(t.env, 10);
    expect(sent).toEqual([{ to: 'hana@x.test', subject: '【予約資料の受取可能】本の一' }]);
  });
  it('前の人が取り消すと次の人に知らせる', async () => {
    const t = await setup();
    t.raw.exec("UPDATE items SET status='available'; INSERT INTO reservations(id,manifestation_id,user_id,status,notified_at) VALUES('r1','m1','mem','ready',datetime('now')); INSERT INTO reservations(id,manifestation_id,user_id) VALUES('r2','m1','adm')");
    await t.call('/my-library/reservations/r1/cancel', 'u', []);
    expect(sent.map((x) => x.to)).toEqual(['adm@x.test']);
  });
});

describe('返却期限', () => {
  const run = async (t: Awaited<ReturnType<typeof setup>>, day: string) => { await sendDueNotices(t.env, day); await runMailJobs(t.env, 10); };
  it('3日前に1回、超過は翌日から週1回(月をまたいでも)', async () => {
    const t = await setup();
    t.raw.exec("INSERT INTO settings(key,value) VALUES('overdue_mail','weekly')");
    t.raw.exec("INSERT INTO loans(id,item_id,user_id,due_date) VALUES('l','a','mem','2027-01-28')");
    const days: string[] = [];
    for (let d = Date.parse('2027-01-20'); d <= Date.parse('2027-02-13'); d += 86_400_000) {
      const day = new Date(d).toISOString().slice(0, 10), before = sent.length;
      await run(t, day);
      if (sent.length > before) days.push(day);
    }
    expect(days).toEqual(['2027-01-25', '2027-01-29', '2027-02-05', '2027-02-12']);
  });
  it('送信アカウントがなければメールは積まない', async () => {
    const t = await setup(false);
    t.raw.exec("INSERT INTO loans(id,item_id,user_id,due_date) VALUES('l','a','mem','2027-01-28')");
    await run(t, '2027-01-29');
    expect(t.log()).toHaveLength(0);
  });
});

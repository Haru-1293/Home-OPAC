import { connect } from 'cloudflare:sockets';
import type { Bindings } from '../env';
import { decryptJson, encryptJson, b64url } from './crypto';

export interface Attachment { filename: string; contentType: string; data: Uint8Array; }
export interface OutMail { bcc?: string[]; to: string[]; subject: string; text?: string; html?: string; attachments?: Attachment[]; from: string; fromName?: string; }

// ---- 資格情報(暗号化保存) ----
export type MailSecret =
  | { kind: 'smtp'; host: string; port: number; secure: 'tls' | 'starttls' | 'none'; auth: 'PLAIN' | 'LOGIN' | 'none'; username?: string; password?: string }
  | { kind: 'gmail'; clientId: string; clientSecret: string; refreshToken: string; tenant?: string }
  | { kind: 'microsoft'; clientId: string; clientSecret: string; refreshToken: string; tenant?: string };
export const sealSecret = (env: Bindings, s: MailSecret) => encryptJson(env.SECRET_KEY, s);
export const openSecret = (env: Bindings, enc: string) => decryptJson<MailSecret>(env.SECRET_KEY, enc);

// ---- MIME ----
const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n');
const b64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const wrap76 = (s: string) => s.replace(/(.{76})/g, '$1\r\n');
const encWord = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(new TextEncoder().encode(s))}?=`);
const noCrlf = (s: string) => s.replace(/[\r\n]+/g, ' ');
export function encodeAddr(addr: string, name?: string): string {
  const a = noCrlf(addr);
  return name ? `"${encWord(noCrlf(name)).replace(/"/g, '')}" <${a}>` : a;
}
/** bccHeader: Gmail/Microsoft は MIME の Bcc 行を宛先として使い、受信者には見せない。SMTP は封筒(RCPT TO)で指定するので書かない */
export function buildMime(m: OutMail, boundarySeed = crypto.randomUUID(), bccHeader = false): string {
  const bAlt = 'alt_' + boundarySeed, bMix = 'mix_' + boundarySeed;
  const head = [`From: ${encodeAddr(m.from, m.fromName)}`, `To: ${m.to.map((t) => encodeAddr(t)).join(', ')}`, ...(bccHeader && m.bcc?.length ? [`Bcc: ${m.bcc.map((t) => encodeAddr(t)).join(',\r\n ')}`] : []), `Subject: ${encWord(noCrlf(m.subject))}`, `Date: ${new Date().toUTCString()}`, `Message-ID: <${boundarySeed}@${m.from.split('@')[1] ?? 'localhost'}>`, 'MIME-Version: 1.0'];
  const textPart = (type: 'plain' | 'html', body: string) => `Content-Type: text/${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(new TextEncoder().encode(body)))}`;
  let body: string, ct: string;
  const hasAtt = !!m.attachments?.length;
  let content: string, contentCt: string;
  if (m.html && m.text) { contentCt = `multipart/alternative; boundary="${bAlt}"`; content = `--${bAlt}\r\n${textPart('plain', crlf(m.text))}\r\n--${bAlt}\r\n${textPart('html', crlf(m.html))}\r\n--${bAlt}--`; }
  else if (m.html) { contentCt = 'text/html; charset=UTF-8'; content = ''; }
  else { contentCt = 'text/plain; charset=UTF-8'; content = ''; }
  if (!hasAtt) {
    if (content) { ct = `Content-Type: ${contentCt}`; body = content; }
    else { const p = textPart(m.html ? 'html' : 'plain', crlf(m.html ?? m.text ?? '')); const [h, ...rest] = p.split('\r\n\r\n'); ct = h; body = rest.join('\r\n\r\n'); }
  } else {
    const inner = content ? `Content-Type: ${contentCt}\r\n\r\n${content}` : textPart(m.html ? 'html' : 'plain', crlf(m.html ?? m.text ?? ''));
    const atts = m.attachments!.map((a) => `--${bMix}\r\nContent-Type: ${noCrlf(a.contentType)}; name="${encWord(noCrlf(a.filename)).replace(/"/g, '')}"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${encWord(noCrlf(a.filename)).replace(/"/g, '')}"\r\n\r\n${wrap76(b64(a.data))}`).join('\r\n');
    ct = `Content-Type: multipart/mixed; boundary="${bMix}"`; body = `--${bMix}\r\n${inner}\r\n${atts}\r\n--${bMix}--`;
  }
  return head.join('\r\n') + '\r\n' + ct + '\r\n\r\n' + body + '\r\n';
}

// ---- SMTP (cloudflare:sockets) ----
class SmtpConn {
  private reader!: ReadableStreamDefaultReader<Uint8Array>; private writer!: WritableStreamDefaultWriter<Uint8Array>; private buf = ''; private dec = new TextDecoder(); private enc = new TextEncoder(); socket: any;
  constructor(private host: string, private port: number, private secureTransport: 'on' | 'off' | 'starttls') {}
  async open() { this.socket = connect({ hostname: this.host, port: this.port }, { secureTransport: this.secureTransport, allowHalfOpen: false }); this.attach(); }
  private attach() { this.reader = this.socket.readable.getReader(); this.writer = this.socket.writable.getWriter(); }
  async upgrade() { this.reader.releaseLock(); this.writer.releaseLock(); this.socket = this.socket.startTls(); this.attach(); this.buf = ''; }
  async read(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    for (;;) {
      let idx;
      while ((idx = this.buf.indexOf('\r\n')) >= 0) {
        const line = this.buf.slice(0, idx); this.buf = this.buf.slice(idx + 2); lines.push(line);
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) return { code: Number(line.slice(0, 3)), lines };
      }
      const { value, done } = await this.reader.read();
      if (done) throw new Error('SMTPサーバーが接続を閉じました');
      this.buf += this.dec.decode(value, { stream: true });
    }
  }
  async send(cmd: string, redact = false): Promise<{ code: number; lines: string[] }> {
    await this.writer.write(this.enc.encode(cmd + '\r\n'));
    const r = await this.read(); void redact; return r;
  }
  async raw(data: string) { await this.writer.write(this.enc.encode(data)); }
  async close() { try { await this.writer.write(this.enc.encode('QUIT\r\n')); } catch { /* ignore */ } try { await this.socket.close(); } catch { /* ignore */ } }
}
const expect = (r: { code: number; lines: string[] }, ok: number[], what: string) => { if (!ok.includes(r.code)) throw new Error(`SMTPエラー(${what}): ${r.lines.join(' ').slice(0, 200)}`); };

export async function sendSmtp(s: Extract<MailSecret, { kind: 'smtp' }>, m: OutMail): Promise<void> {
  if (s.auth !== 'none' && s.secure === 'none') throw new Error('認証付きSMTPには TLS/STARTTLS が必要です(平文での認証情報送信は許可しません)');
  const c = new SmtpConn(s.host, s.port, s.secure === 'tls' ? 'on' : s.secure === 'starttls' ? 'starttls' : 'off');
  try {
    await c.open();
    expect(await c.read(), [220], '接続');
    let r = await c.send('EHLO library.local'); expect(r, [250], 'EHLO');
    if (s.secure === 'starttls') { expect(await c.send('STARTTLS'), [220], 'STARTTLS'); await c.upgrade(); r = await c.send('EHLO library.local'); expect(r, [250], 'EHLO'); }
    if (s.auth === 'PLAIN') {
      expect(await c.send('AUTH PLAIN ' + btoa(`\0${s.username ?? ''}\0${s.password ?? ''}`)), [235], '認証');
    } else if (s.auth === 'LOGIN') {
      expect(await c.send('AUTH LOGIN'), [334], '認証'); expect(await c.send(btoa(s.username ?? '')), [334], '認証'); expect(await c.send(btoa(s.password ?? '')), [235], '認証');
    }
    const addr = (a: string) => a.replace(/[<>\r\n]/g, '');
    expect(await c.send(`MAIL FROM:<${addr(m.from)}>`), [250], 'MAIL FROM');
    for (const t of m.to) expect(await c.send(`RCPT TO:<${addr(t)}>`), [250, 251], 'RCPT TO');
    // まとめて送るときは、1件が拒否されても残りには届ける
    for (const t of m.bcc ?? []) { const x = await c.send(`RCPT TO:<${addr(t)}>`); if (![250, 251].includes(x.code)) console.warn('SMTP: 宛先が拒否されました', x.code); }
    expect(await c.send('DATA'), [354], 'DATA');
    // ドットスタッフィング
    const body = buildMime(m).replace(/^\./gm, '..');
    await c.raw(body + '\r\n.\r\n');
    expect(await c.read(), [250], '本文送信');
  } finally { await c.close(); }
}

// ---- OAuth 2.0 送信 (Gmail API / Microsoft Graph) ----
async function refresh(s: Extract<MailSecret, { kind: 'gmail' | 'microsoft' }>): Promise<string> {
  const url = s.kind === 'gmail' ? 'https://oauth2.googleapis.com/token' : `https://login.microsoftonline.com/${s.tenant || 'common'}/oauth2/v2.0/token`;
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: s.refreshToken, client_id: s.clientId, client_secret: s.clientSecret });
  if (s.kind === 'microsoft') body.set('scope', 'https://graph.microsoft.com/Mail.Send offline_access');
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  if (!r.ok) throw new Error(`OAuthトークン更新に失敗しました(${r.status})。送信アカウントを再認可してください`);
  return ((await r.json()) as { access_token: string }).access_token;
}
export async function sendGmail(s: Extract<MailSecret, { kind: 'gmail' }>, m: OutMail): Promise<void> {
  const token = await refresh(s);
  const raw = b64url(new TextEncoder().encode(buildMime(m, undefined, true)));
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ raw }) });
  if (!r.ok) throw new Error(`Gmail送信エラー(${r.status}): ${(await r.text()).slice(0, 200)}`);
}
export async function sendGraph(s: Extract<MailSecret, { kind: 'microsoft' }>, m: OutMail): Promise<void> {
  const token = await refresh(s);
  // MIME形式(base64)で送信。Graphは text/plain でMIMEを受け付ける
  const r = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' }, body: b64(new TextEncoder().encode(buildMime(m, undefined, true))) });
  if (r.status !== 202 && !r.ok) throw new Error(`Microsoft送信エラー(${r.status}): ${(await r.text()).slice(0, 200)}`);
}

const escHtml = (s: string) => s.replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[x]!));
/** 本文(テキスト)をHTMLメールの体裁にする。スタイルはメールソフトのためにすべて要素に直接書く */
export function textToHtml(text: string, subject: string, appName: string): string {
  const body = escHtml(text.trim()).replace(/https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$'()*+,;=%]+(?:&amp;[A-Za-z0-9\-._~:\/?#\[\]@!$'()*+,;=%]*)*/g, (u) => `<a href="${u}" style="color:#1f4e79">${u}</a>`)
    .split(/\n{2,}/).map((p) => `<p style="margin:0 0 16px">${p.replace(/\n/g, '<br>')}</p>`).join('');
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(subject)}</title></head>`
    + `<body style="margin:0;padding:0;background:#f4f6f8;color:#1d2329;font-family:-apple-system,BlinkMacSystemFont,'Hiragino Sans','Noto Sans JP',Meiryo,sans-serif">`
    + `<div style="max-width:560px;margin:0 auto;padding:16px"><div style="background:#1f4e79;color:#ffffff;padding:14px 20px;border-radius:8px 8px 0 0;font-size:16px;font-weight:bold">${escHtml(appName)}</div>`
    + `<div style="background:#ffffff;border:1px solid #dde3e9;border-top:0;border-radius:0 0 8px 8px;padding:20px;font-size:15px;line-height:1.8;overflow-wrap:anywhere">${body}</div></div></body></html>`;
}

export async function deliver(env: Bindings, secretEnc: string, mail: OutMail): Promise<void> {
  // すべてHTMLメール(テキスト版も添える)
  const m = mail.html ? mail : { ...mail, html: textToHtml(mail.text ?? '', mail.subject, env.APP_NAME) };
  const s = await openSecret(env, secretEnc);
  if (s.kind === 'smtp') return sendSmtp(s, m);
  if (s.kind === 'gmail') return sendGmail(s, m);
  return sendGraph(s, m);
}

// ---- アカウント取得・ログ付き送信・再試行 ----
export async function getAccount(db: D1Database, id?: string | null) {
  const q = id ? db.prepare('SELECT * FROM mail_accounts WHERE id=?').bind(id) : db.prepare('SELECT * FROM mail_accounts ORDER BY is_default DESC, created_at LIMIT 1');
  return q.first<{ id: string; label: string; kind: string; from_address: string; secret_enc: string }>();
}
/** 送信してログに記録。失敗時は status=failed で保存(後で再試行) */
export async function sendLogged(env: Bindings, accountId: string | null, mail: Omit<OutMail, 'from'>, kind = 'manual', retryOf?: number): Promise<{ ok: boolean; error?: string }> {
  const acc = await getAccount(env.DB, accountId);
  const rec = (status: string, err: string | null) => retryOf
    ? env.DB.prepare("UPDATE mail_log SET status=?, error=?, attempts=attempts+1, sent_at=CASE WHEN ?='sent' THEN datetime('now') ELSE sent_at END WHERE id=?").bind(status, err, status, retryOf).run()
    : env.DB.prepare("INSERT INTO mail_log(account_id,to_address,subject,kind,status,attempts,error,payload,sent_at) VALUES(?,?,?,?,?,1,?,?,CASE WHEN ?='sent' THEN datetime('now') END)")
      .bind(acc?.id ?? null, mail.to.join(', '), mail.subject, kind, status, err, // 管理者招待の本文は1回限りのURLを含むので保存しない(再送は招待ページから)
        kind === 'admin_invite' ? null : JSON.stringify({ text: mail.text, html: mail.html, fromName: mail.fromName }).slice(0, 60000), status).run();
  if (!acc) { await rec('failed', '送信アカウントが設定されていません'); return { ok: false, error: '送信アカウントが設定されていません' }; }
  try { await deliver(env, acc.secret_enc, { ...mail, from: acc.from_address }); await rec('sent', null); return { ok: true }; }
  catch (e) { const msg = e instanceof Error ? e.message : String(e); await rec('failed', msg.slice(0, 500)); return { ok: false, error: msg }; }
}
/** 失敗ログの再試行(添付なしの本文のみ) */
export async function retryMail(env: Bindings, logId: number): Promise<{ ok: boolean; error?: string }> {
  const r = await env.DB.prepare("SELECT * FROM mail_log WHERE id=? AND status='failed'").bind(logId).first<{ account_id: string | null; to_address: string; subject: string; kind: string; payload: string | null }>();
  if (!r) return { ok: false, error: '再試行できる送信ログがありません' };
  if (r.kind === 'admin_invite') return { ok: false, error: '管理者招待は「招待」ページの再送を使ってください' };
  const p = r.payload ? JSON.parse(r.payload) as { text?: string; html?: string; fromName?: string } : {};
  return sendLogged(env, r.account_id, { to: r.to_address.split(', '), subject: r.subject, text: p.text, html: p.html, fromName: p.fromName }, r.kind, logId);
}
export function renderTemplate(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
}

/** HTMLメールの組み立て: 本文の安全化と装飾、テキスト版、共通の枠(ヘッダー・フッター)。メールソフト向けにスタイルは要素に直接書く */
export const escHtml = (s: string) => s.replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[x]!));

const STYLE: Record<string, string> = {
  p: 'margin:0 0 16px', h1: 'margin:0 0 16px;font-size:22px;line-height:1.4;color:#1f4e79', h2: 'margin:24px 0 12px;font-size:18px;line-height:1.4;color:#1f4e79;border-bottom:1px solid #dde3e9;padding-bottom:4px',
  h3: 'margin:20px 0 8px;font-size:16px;color:#1d2329', h4: 'margin:16px 0 8px;font-size:15px', h5: 'margin:16px 0 8px;font-size:15px', h6: 'margin:16px 0 8px;font-size:15px',
  a: 'color:#1f4e79;text-decoration:underline', img: 'max-width:100%;height:auto', ul: 'margin:0 0 16px;padding-left:22px', ol: 'margin:0 0 16px;padding-left:22px', li: 'margin:0 0 4px',
  blockquote: 'margin:0 0 16px;padding:2px 0 2px 14px;border-left:3px solid #c5d3e0;color:#55606b', pre: 'margin:0 0 16px;padding:12px;background:#f4f6f8;border-radius:6px;white-space:pre-wrap;font-size:13px',
  code: 'font-family:ui-monospace,Menlo,Consolas,monospace;font-size:90%', hr: 'border:0;border-top:1px solid #dde3e9;margin:20px 0', table: 'border-collapse:collapse;margin:0 0 16px;width:100%',
  th: 'border:1px solid #dde3e9;padding:6px 10px;background:#f4f6f8;text-align:left', td: 'border:1px solid #dde3e9;padding:6px 10px',
};
const TAGS = new Set([...Object.keys(STYLE), 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'thead', 'tbody', 'tr', 'div', 'span']);
const VOID = new Set(['br', 'hr', 'img']);
const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, e: string) => {
  if (e[0] !== '#') return ENTITY[e.toLowerCase()] ?? all;
  const n = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
});
const text = (s: string) => s.replace(/&(?!(#\d+|#x[0-9a-f]+|\w+);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const safeStyle = (s: string) => s.split(';').map((x) => x.trim())
  .filter((x) => /^(color|background-color|font-size|font-weight|font-style|font-family|text-align|text-decoration|line-height|width|height|margin(-\w+)?|padding(-\w+)?|border(-\w+)*)\s*:\s*[#%.,\w\s'()-]+$/i.test(x) && !/url|expression/i.test(x)).join(';');

/** 許可した要素と属性だけで組み立て直す(スクリプトやイベント属性は残らない)。閉じ忘れは閉じる */
export function cleanHtml(input: string, baseUrl = ''): string {
  const src = input.replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/<(script|style|iframe|object|title|textarea|noscript|template|svg|math)\b[\s\S]*?(<\/\1\s*>|$)/gi, '');
  const tag = /<(\/)?([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
  const open: string[] = []; let out = '', at = 0, m: RegExpExecArray | null;
  while ((m = tag.exec(src))) {
    out += text(src.slice(at, m.index)); at = tag.lastIndex;
    const name = m[2]!.toLowerCase();
    if (!TAGS.has(name)) continue;
    if (m[1]) { const i = open.lastIndexOf(name); if (i >= 0) while (open.length > i) out += `</${open.pop()}>`; continue; }
    const attrs: Record<string, string> = {};
    for (const a of m[3]!.matchAll(/([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) attrs[a[1]!.toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? '');
    let extra = '';
    const url = (v: string) => (v.startsWith('/') && !v.startsWith('//') ? (baseUrl ? baseUrl + v : '') : v).trim();
    if (name === 'a') { const h = url(attrs.href ?? ''); if (/^(https?:\/\/|mailto:)/i.test(h)) extra += ` href="${escHtml(h)}"`; }
    if (name === 'img') { const s = url(attrs.src ?? ''); if (!/^https:\/\//i.test(s)) continue; extra += ` src="${escHtml(s)}" alt="${escHtml(attrs.alt ?? '')}"`; }
    for (const k of ['width', 'height', 'colspan', 'rowspan']) if (/^\d{1,4}%?$/.test(attrs[k] ?? '')) extra += ` ${k}="${attrs[k]}"`;
    const style = [STYLE[name], safeStyle(attrs.style ?? '')].filter(Boolean).join(';');
    out += `<${name}${extra}${style ? ` style="${escHtml(style)}"` : ''}>`;
    if (!VOID.has(name)) open.push(name);
  }
  out += text(src.slice(at));
  while (open.length) out += `</${open.pop()}>`;
  return out.trim();
}

/** テキスト版(サイトの通知にも使う)。cleanHtml を通したHTMLを渡す */
export function htmlToText(html: string): string {
  return decode(html.replace(/\n/g, ' ')
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_, u, t) => { const label = t.replace(/<[^>]+>/g, ''); return label === u ? u : `${label} (${u})`; })
    .replace(/<img [^>]*alt="([^"]*)"[^>]*>/g, '$1').replace(/<br[^>]*>/g, '\n').replace(/<li[^>]*>/g, '\n・').replace(/<\/(td|th)>/g, ' ')
    .replace(/<\/(p|h\d|ul|ol|blockquote|pre|table|div)>|<hr[^>]*>/g, '\n\n').replace(/<\/tr>/g, '\n').replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** ふつうの文章を本文のHTMLにする(URLはリンクにする) */
export function textToFragment(value: string): string {
  return cleanHtml(escHtml(value.trim()).replace(/https?:\/\/(?:&amp;|[A-Za-z0-9\-._~:\/?#\[\]@!$'()*+,;=%])+/g, (u) => `<a href="${u}">${u}</a>`)
    .split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join(''));
}

export interface Frame { appName: string; footer?: string; siteUrl?: string }
export const DEFAULT_FOOTER = 'このメールは自動で送信しています。心当たりがない場合は、図書室の管理者にお知らせください。';
/** 共通の枠に本文を入れる */
export function wrapMail(body: string, subject: string, f: Frame): string {
  const foot = escHtml(f.footer ?? DEFAULT_FOOTER).replace(/\n/g, '<br>'), site = f.siteUrl && /^https?:\/\//.test(f.siteUrl) ? escHtml(f.siteUrl) : '';
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(subject)}</title></head>`
    + `<body style="margin:0;padding:0;background:#eef2f5;color:#1d2329;font-family:-apple-system,BlinkMacSystemFont,'Hiragino Sans','Noto Sans JP',Meiryo,sans-serif">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f5"><tr><td align="center" style="padding:20px 10px">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;text-align:left">`
    + `<tr><td style="background:#1f4e79;color:#ffffff;padding:18px 24px;border-radius:10px 10px 0 0;font-size:18px;font-weight:bold">${escHtml(f.appName)}</td></tr>`
    + `<tr><td style="background:#ffffff;padding:24px 24px 8px;font-size:15px;line-height:1.8;overflow-wrap:anywhere;word-break:break-word">${body}</td></tr>`
    + (site ? `<tr><td style="background:#ffffff;padding:0 24px 24px"><a href="${site}" style="display:inline-block;background:#1f4e79;color:#ffffff;text-decoration:none;padding:10px 20px;border-radius:6px;font-size:14px;font-weight:bold">${escHtml(f.appName)}を開く</a></td></tr>` : '<tr><td style="background:#ffffff;height:8px"></td></tr>')
    + `<tr><td style="background:#f7f9fb;border-top:1px solid #dde3e9;border-radius:0 0 10px 10px;padding:14px 24px;color:#6b7580;font-size:12px;line-height:1.7">${foot}</td></tr>`
    + `</table></td></tr></table></body></html>`;
}

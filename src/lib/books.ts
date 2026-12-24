import { normalizeIsbn } from './isbn';

export interface BiblioData {
  isbn13: string; title: string; titleKana?: string; subtitle?: string; authors: string; publisher: string;
  pubDate?: string; series?: string; ndc?: string; subjects?: string; description?: string; coverUrl?: string; source: string;
}
const UA = 'MyLibraryOPAC/1.0 (personal library; contact: owner)';
async function fetchText(url: string, ms = 8000): Promise<string | null> {
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, signal: AbortSignal.timeout(ms), cf: { cacheTtl: 3600 } } as RequestInit);
    return r.ok ? await r.text() : null;
  } catch { return null; }
}
const decodeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tagAll = (xml: string, tag: string): string[] => {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'); const out: string[] = []; let m;
  while ((m = re.exec(xml))) { const v = decodeXml(m[1].replace(/<!\[CDATA\[|\]\]>/g, '')).trim(); if (v) out.push(v); }
  return out;
};

/** openBD (https://openbd.jp/) */
export async function fromOpenBD(isbn: string): Promise<Partial<BiblioData> | null> {
  const t = await fetchText(`https://api.openbd.jp/v1/get?isbn=${isbn}`);
  if (!t) return null;
  try {
    const j = JSON.parse(t) as ({ summary?: Record<string, string>; onix?: any } | null)[];
    const s = j?.[0]?.summary; if (!s) return null;
    const d: Partial<BiblioData> = { title: [s.title, s.volume].filter(Boolean).join(' ').trim(), authors: (s.author || '').trim(), publisher: s.publisher || '', series: s.series || undefined, coverUrl: s.cover || undefined, source: 'openBD' };
    const pd = s.pubdate; if (pd) d.pubDate = /^\d{8}$/.test(pd) ? `${pd.slice(0, 4)}-${pd.slice(4, 6)}-${pd.slice(6)}` : pd;
    try { const x = j[0]!.onix; d.titleKana = x?.DescriptiveDetail?.TitleDetail?.TitleElement?.TitleText?.collationkey || undefined;
      const text = x?.CollateralDetail?.TextContent?.[0]?.Text; if (text) d.description = String(text).slice(0, 2000);
      const subj = x?.DescriptiveDetail?.Subject; const ndc = Array.isArray(subj) ? subj.find((q: any) => q.SubjectSchemeIdentifier === '78') : null; if (ndc?.SubjectCode) d.ndc = ndc.SubjectCode; } catch { /* 任意項目 */ }
    return d;
  } catch { return null; }
}
/** 国立国会図書館サーチ OpenSearch。出典: 国立国会図書館サーチ */
export async function fromNdl(isbn: string): Promise<Partial<BiblioData> | null> {
  const t = await fetchText(`https://ndlsearch.ndl.go.jp/api/opensearch?isbn=${isbn}&cnt=1`);
  if (!t) return null;
  const item = /<item>([\s\S]*?)<\/item>/.exec(t)?.[1]; if (!item) return null;
  const title = tagAll(item, 'dc:title')[0]; if (!title) return null;
  const issued = tagAll(item, 'dcterms:issued')[0];
  return { title, titleKana: tagAll(item, 'dcndl:titleTranscription')[0], authors: tagAll(item, 'dc:creator').join('; '), publisher: tagAll(item, 'dc:publisher')[0] || '',
    pubDate: issued, series: tagAll(item, 'dcndl:seriesTitle')[0], subjects: tagAll(item, 'dc:subject').filter((x) => !/^NDC|^[0-9.]+$/.test(x)).slice(0, 10).join('; ') || undefined,
    ndc: tagAll(item, 'dc:subject').find((x) => /^[0-9.]+$/.test(x)), coverUrl: `https://ndlsearch.ndl.go.jp/thumbnail/${isbn}.jpg`, source: '国立国会図書館サーチ' };
}
/** Google Books */
export async function fromGoogle(isbn: string): Promise<Partial<BiblioData> | null> {
  const t = await fetchText(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}&maxResults=1`);
  if (!t) return null;
  try {
    const v = (JSON.parse(t).items?.[0]?.volumeInfo); if (!v?.title) return null;
    const img = (v.imageLinks?.thumbnail || '').replace(/^http:/, 'https:');
    return { title: v.title, subtitle: v.subtitle, authors: (v.authors || []).join('; '), publisher: v.publisher || '', pubDate: v.publishedDate, description: v.description?.slice(0, 2000), coverUrl: img || undefined, source: 'Google Books' };
  } catch { return null; }
}

/** 複数取得元を優先順位(openBD > NDL > Google Books)でマージ */
export async function lookupIsbn(raw: string): Promise<BiblioData | null> {
  const isbn = normalizeIsbn(raw); if (!isbn) return null;
  const rs = await Promise.all([fromOpenBD(isbn), fromNdl(isbn), fromGoogle(isbn)]);
  const found = rs.filter((x): x is Partial<BiblioData> => !!x && !!x.title);
  if (!found.length) return null;
  const pick = <K extends keyof BiblioData>(k: K) => found.map((f) => f[k]).find((v) => v !== undefined && v !== '') as BiblioData[K] | undefined;
  return { isbn13: isbn, title: pick('title')!, titleKana: pick('titleKana'), subtitle: pick('subtitle'), authors: pick('authors') || '', publisher: pick('publisher') || '', pubDate: pick('pubDate'),
    series: pick('series'), ndc: pick('ndc'), subjects: pick('subjects'), description: pick('description'), coverUrl: pick('coverUrl'), source: [...new Set(found.map((f) => f.source))].join(' + ') };
}

// ---- 書影 ----
/** SSRF対策: HTTPSかつ許可ホストのみ */
const COVER_HOSTS = [/^cover\.openbd\.jp$/, /^ndlsearch\.ndl\.go\.jp$/, /^books\.google\.[a-z.]+$/, /^books\.googleusercontent\.com$/, /^[a-z0-9-]+\.googleusercontent\.com$/];
export function isAllowedCoverUrl(u: string): boolean {
  try { const x = new URL(u); return x.protocol === 'https:' && !x.username && !x.password && (x.port === '' || x.port === '443') && COVER_HOSTS.some((r) => r.test(x.hostname)); } catch { return false; }
}
export function coverCandidates(isbn: string | null, stored: string | null): string[] {
  const c = [stored, isbn ? `https://cover.openbd.jp/${isbn}.jpg` : null, isbn ? `https://ndlsearch.ndl.go.jp/thumbnail/${isbn}.jpg` : null];
  return [...new Set(c.filter((x): x is string => !!x && isAllowedCoverUrl(x)))];
}
export type CoverResult = { ok: true; body: ArrayBuffer; type: string } | { ok: false; permanent: boolean };
/** リダイレクトを手動追跡し、各ホップで許可ホストを再検証。画像・サイズ(2MB)を確認 */
export async function fetchCover(url: string): Promise<CoverResult> {
  let cur = url;
  try {
    for (let hop = 0; hop < 3; hop++) {
      if (!isAllowedCoverUrl(cur)) return { ok: false, permanent: true };
      const r = await fetch(cur, { redirect: 'manual', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
      if (r.status >= 300 && r.status < 400) { const loc = r.headers.get('location'); if (!loc) return { ok: false, permanent: true }; cur = new URL(loc, cur).toString(); continue; }
      if (r.status === 404 || r.status === 403 || r.status === 410) return { ok: false, permanent: true };
      if (!r.ok) return { ok: false, permanent: false };
      const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!/^image\/(jpeg|png|gif|webp)$/.test(type)) return { ok: false, permanent: true };
      const buf = await r.arrayBuffer();
      if (buf.byteLength > 2_000_000 || buf.byteLength < 200) return { ok: false, permanent: true };
      return { ok: true, body: buf, type };
    }
    return { ok: false, permanent: true };
  } catch { return { ok: false, permanent: false }; }
}
export const PLACEHOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 170"><rect width="120" height="170" fill="#e9ecef"/><rect x="8" y="8" width="104" height="154" fill="none" stroke="#adb5bd"/><text x="60" y="88" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#495057">書影なし</text></svg>`;

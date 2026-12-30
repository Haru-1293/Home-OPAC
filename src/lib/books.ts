import { normalizeIsbn } from './isbn';

export interface BiblioData {
  isbn13: string; title: string; titleKana?: string; subtitle?: string; authors: string; authorsKana?: string; publisher: string; price?: number;
  pubDate?: string; series?: string; ndc?: string; subjects?: string; description?: string; coverUrl?: string; source: string;
}
const UA = 'MyLibraryOPAC/1.0 (personal library; contact: owner)';
/** 取得元ごとの失敗理由を report に残す(画面のエラー表示とWorkersのログで原因を追えるように) */
async function fetchText(url: string, name: string, report: string[], headers: Record<string, string> = {}, ms = 8000): Promise<string | null> {
  try {
    // HTTPキャッシュは使わない(「該当なし」もHTTP 200で返るため)。取得できた書誌はD1に保存され、次回はそれを使う
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*', ...headers }, signal: AbortSignal.timeout(ms), cache: 'no-store' });
    if (r.ok) return await r.text();
    report.push(`${name}: HTTP ${r.status}`);
  } catch (e) {
    report.push(`${name}: ${(e as Error).name === 'TimeoutError' ? '時間切れ' : '接続失敗'}`);
  }
  return null;
}
const decodeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tagAll = (xml: string, tag: string): string[] => {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'); const out: string[] = []; let m;
  while ((m = re.exec(xml))) { const v = decodeXml(m[1].replace(/<!\[CDATA\[|\]\]>/g, '')).trim(); if (v) out.push(v); }
  return out;
};

/** openBD (https://openbd.jp/) はカンマ区切りで複数のISBNを1回で問い合わせできる(応答は指定順、該当なしはnull) */
type OpenBdEntry = { summary?: Record<string, string>; onix?: any } | null;
async function fetchOpenBD(isbns: string[], report: string[]): Promise<OpenBdEntry[]> {
  const t = await fetchText(`https://api.openbd.jp/v1/get?isbn=${isbns.join(',')}`, 'openBD', report);
  if (!t) return [];
  try { const j = JSON.parse(t); return Array.isArray(j) ? j : []; } catch { return []; }
}
/** 出版日の書き方を YYYY-MM-DD / YYYY-MM にそろえる(202307、2023.7 など)。それ以外はそのまま */
function isoDate(v: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})?$/.exec(v) ?? /^(\d{4})\.(\d{1,2})(?:\.(\d{1,2}))?$/.exec(v);
  return m ? [m[1], m[2], m[3]].filter(Boolean).map((x) => x!.padStart(2, '0')).join('-') : v;
}
/** ONIX の叢書の番号 */
function collectionNumbers(onix: any): string[] {
  const d = onix?.DescriptiveDetail;
  return [d?.Collection].flat().flatMap((c: any) => [c?.TitleDetail].flat()).flatMap((t: any) => [t?.TitleElement].flat()).map((e: any) => String(e?.PartNumber ?? '')).filter(Boolean);
}
function parseOpenBD(entry: OpenBdEntry | undefined): Partial<BiblioData> | null {
  try {
    const s = entry?.summary; if (!s) return null;
    // summary.volume には、本の巻数ではなく叢書の番号(新書の702など)が入ることがある。その場合は書名に付けず、シリーズに入れる
    const labelNo = !!s.volume && /新書|文庫|ブックス|選書|叢書|ライブラリ|ブルーバックス/.test(s.series || '') && collectionNumbers(entry!.onix).includes(String(s.volume));
    const d: Partial<BiblioData> = { title: [s.title, labelNo ? '' : s.volume].filter(Boolean).join(' ').trim(), authors: (s.author || '').trim(), publisher: s.publisher || '', series: (labelNo ? `${s.series} ; ${s.volume}` : s.series) || undefined, coverUrl: s.cover || undefined, source: 'openBD' };
    if (s.pubdate) d.pubDate = isoDate(s.pubdate);
    try {
      const kana = [entry!.onix?.DescriptiveDetail?.Contributor].flat().map((p: any) => p?.PersonName?.collationkey).filter(Boolean).join('; '); if (kana) d.authorsKana = kana;
      const yen = [entry!.onix?.ProductSupply?.SupplyDetail?.Price].flat().find((p: any) => p && (p.CurrencyCode ?? 'JPY') === 'JPY' && Number(p.PriceAmount) > 0); if (yen) d.price = Math.round(Number((yen as any).PriceAmount)); } catch { /* 任意項目 */ }
    try { const x = entry!.onix; d.titleKana = x?.DescriptiveDetail?.TitleDetail?.TitleElement?.TitleText?.collationkey || undefined;
      const text = x?.CollateralDetail?.TextContent?.[0]?.Text; if (text) d.description = String(text).slice(0, 2000);
      const subj = x?.DescriptiveDetail?.Subject; const ndc = Array.isArray(subj) ? subj.find((q: any) => q.SubjectSchemeIdentifier === '40' /* NDC。78はCコードなので使わない */) : null; if (ndc?.SubjectCode) d.ndc = ndc.SubjectCode; } catch { /* 任意項目 */ }
    return d;
  } catch { return null; }
}
/** openBD だけをまとめて調べる(後からの補完用。通信は1回) */
export async function fromOpenBDs(isbns: string[], report: string[] = []): Promise<(Partial<BiblioData> | null)[]> {
  const list = await fetchOpenBD(isbns, report);
  return isbns.map((_, i) => parseOpenBD(list[i]));
}
export async function fromOpenBD(isbn: string, report: string[] = []): Promise<Partial<BiblioData> | null> {
  return parseOpenBD((await fetchOpenBD([isbn], report))[0]);
}
/** dc:subject の分類番号。版が指定されたもの(dcndl:NDC10 など)は新しい版を優先する */
function pickNdc(item: string): string | undefined {
  for (const v of ['10', '9', '8']) {
    const m = new RegExp(`<dc:subject[^>]*xsi:type="dcndl:NDC${v}"[^>]*>\\s*([0-9][0-9.]*)\\s*</dc:subject>`).exec(item);
    if (m) return m[1];
  }
  return tagAll(item, 'dc:subject').find((x) => /^\d{3}(\.\d+)?$/.test(x));
}
/** 国立国会図書館サーチは応答に時間がかかることがあるので、他より長く待つ */
const NDL_TIMEOUT_MS = 25_000;
/** 再取得は、時間がかかっても取り直したい操作なのでさらに長く待つ */
export const NDL_REFETCH_TIMEOUT_MS = 60_000;
/**
 * 国立国会図書館サーチ OpenSearch。出典: 国立国会図書館サーチ
 * 対象は国立国会図書館の蔵書データ(iss-ndl-opac。CC BYで利用申請が不要)に絞る。
 * 同じISBNに複数の書誌があるときは、分類番号を持つものを使う
 */
export async function fromNdl(isbn: string, report: string[] = [], timeoutMs = NDL_TIMEOUT_MS): Promise<Partial<BiblioData> | null> {
  const t = await fetchText(`https://ndlsearch.ndl.go.jp/api/opensearch?isbn=${isbn}&dpid=iss-ndl-opac&cnt=5`, '国立国会図書館', report, {}, timeoutMs);
  if (!t) return null;
  const items = [...t.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]!).filter((x) => tagAll(x, 'dc:title')[0]);
  const item = items.find((x) => pickNdc(x)) ?? items[0]; if (!item) return null;
  const issued = tagAll(item, 'dcterms:issued')[0];
  return { title: tagAll(item, 'dc:title')[0]!, titleKana: tagAll(item, 'dcndl:titleTranscription')[0], authors: tagAll(item, 'dc:creator').join('; '), authorsKana: tagAll(item, 'dcndl:creatorTranscription').join('; ') || undefined, publisher: tagAll(item, 'dc:publisher')[0] || '',
    price: Number(/^([0-9,]+)\s*円/.exec(tagAll(item, 'dcndl:price')[0] ?? '')?.[1]?.replace(/,/g, '')) || undefined,
    pubDate: issued && isoDate(issued), series: tagAll(item, 'dcndl:seriesTitle')[0], // 件名は xsi:type のないもの(付いているのは NDC や NDLC などの分類記号)
    subjects: tagAll(item.replace(/<dc:subject\s[^>]*>[\s\S]*?<\/dc:subject>/g, ''), 'dc:subject').filter((x) => !/^NDC|^[0-9.]+$/.test(x)).slice(0, 10).join('; ') || undefined,
    ndc: pickNdc(item), source: '国立国会図書館サーチ' };
}
/** Google Books */
export async function fromGoogle(isbn: string, report: string[] = [], apiKey?: string): Promise<Partial<BiblioData> | null> {
  const t = await fetchText(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}&maxResults=1`, 'Google Books', report, apiKey ? { 'x-goog-api-key': apiKey } : {}); // キーはURLに載せない(ログに残さないため)
  if (!t) return null;
  try {
    const v = (JSON.parse(t).items?.[0]?.volumeInfo); if (!v?.title) return null;
    const img = (v.imageLinks?.thumbnail || '').replace(/^http:/, 'https:');
    return { title: v.title, subtitle: v.subtitle, authors: (v.authors || []).join('; '), publisher: v.publisher || '', pubDate: v.publishedDate, description: v.description?.slice(0, 2000), coverUrl: img || undefined, source: 'Google Books' };
  } catch { return null; }
}

type Source = Partial<BiblioData> | null;
/** 複数取得元を優先順位(openBD > NDL > Google Books)でマージ */
function mergeSources(isbn: string, rs: Source[], report: string[]): BiblioData | null {
  const found = rs.filter((x): x is Partial<BiblioData> => !!x && !!x.title);
  if (!found.length) { console.warn('書誌を取得できません', isbn, report.join(' / ')); return null; }
  const pick = <K extends keyof BiblioData>(k: K) => found.map((f) => f[k]).find((v) => v !== undefined && v !== '') as BiblioData[K] | undefined;
  return { isbn13: isbn, title: pick('title')!, titleKana: pick('titleKana'), subtitle: pick('subtitle'), authors: pick('authors') || '', authorsKana: pick('authorsKana'), price: pick('price'), publisher: pick('publisher') || '', pubDate: pick('pubDate'),
    series: pick('series'), ndc: pick('ndc'), subjects: pick('subjects'), description: pick('description'), coverUrl: pick('coverUrl'), source: [...new Set(found.map((f) => f.source))].join(' + ') };
}
async function askSource(name: string, report: string[], from: (r: string[]) => Promise<Source>): Promise<Source> {
  const own: string[] = [];
  const d = await from(own);
  if (!d?.title) report.push(own[0] ?? `${name}: 該当なし`);
  return d;
}

/**
 * 1回の呼び出しで調べる冊数の上限。無料プランの外部通信は1回の呼び出しあたり50回(リダイレクトも1回に数える)。
 * openBDは全冊まとめて1回、国立国会図書館とGoogle Booksは1冊ずつなので 1 + 2×10 = 21回。すべて1段転送されても41回で収まる
 */
export const LOOKUP_BATCH_MAX = 10;
export interface Lookup { data: BiblioData | null; report: string[] }

/** 正規化済みISBNをまとめて調べる(呼び出し側で LOOKUP_BATCH_MAX 以下にする) */
export async function lookupIsbns(isbns: string[], googleKey?: string, ndlTimeoutMs?: number): Promise<Map<string, Lookup>> {
  const list = [...new Set(isbns)].slice(0, LOOKUP_BATCH_MAX), out = new Map<string, Lookup>();
  if (!list.length) return out;
  const bdReport: string[] = [], bd = await fetchOpenBD(list, bdReport);
  // 国立国会図書館は同時の問い合わせを避けるよう案内しているので1冊ずつ。続けて失敗したら残りは問い合わせない
  const ndl = new Map<string, { data: Source; report: string[] }>();
  const askNdl = async () => {
    let failed = 0;
    for (const isbn of list) {
      const own: string[] = [];
      if (failed >= 2) { ndl.set(isbn, { data: null, report: ['国立国会図書館: 続けて失敗したため中断'] }); continue; }
      const data = await askSource('国立国会図書館', own, (r) => fromNdl(isbn, r, ndlTimeoutMs));
      failed = own.some((x) => /HTTP|時間切れ|接続失敗/.test(x)) ? failed + 1 : 0;
      ndl.set(isbn, { data, report: own });
    }
  };
  // Google Books は3冊ずつ(応答ヘッダ待ちの同時接続は6本まで)
  const google = new Map<string, { data: Source; report: string[] }>();
  const askGoogle = async () => {
    for (let i = 0; i < list.length; i += 3) {
      await Promise.all(list.slice(i, i + 3).map(async (isbn) => {
        const own: string[] = [];
        google.set(isbn, { data: await askSource('Google Books', own, (r) => fromGoogle(isbn, r, googleKey)), report: own });
      }));
    }
  };
  await Promise.all([askNdl(), askGoogle()]);
  list.forEach((isbn, i) => {
    const openbd = parseOpenBD(bd[i]), n = ndl.get(isbn)!, g = google.get(isbn)!;
    const report = [...(openbd?.title ? [] : [bdReport[0] ?? 'openBD: 該当なし']), ...n.report, ...g.report];
    out.set(isbn, { data: mergeSources(isbn, [openbd, n.data, g.data], report), report });
  });
  return out;
}
export async function lookupIsbn(raw: string, report: string[] = [], googleKey?: string, ndlTimeoutMs?: number): Promise<BiblioData | null> {
  const isbn = normalizeIsbn(raw); if (!isbn) return null;
  const r = (await lookupIsbns([isbn], googleKey, ndlTimeoutMs)).get(isbn)!;
  report.push(...r.report);
  return r.data;
}

// ---- 書影 ----
/** SSRF対策: HTTPSかつ許可ホストのみ */
const COVER_HOSTS = [/^cover\.openbd\.jp$/, /^ndlsearch\.ndl\.go\.jp$/, /^books\.google\.[a-z.]+$/, /^books\.googleusercontent\.com$/, /^[a-z0-9-]+\.googleusercontent\.com$/];
export function isAllowedCoverUrl(u: string): boolean {
  try { const x = new URL(u); return x.protocol === 'https:' && !x.username && !x.password && (x.port === '' || x.port === '443') && COVER_HOSTS.some((r) => r.test(x.hostname)); } catch { return false; }
}
export function coverCandidates(isbn: string | null, stored: string | null): string[] {
  const c = [stored, isbn ? `https://cover.openbd.jp/${isbn}.jpg` : null];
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
      // 403は一時的な遮断の場合があるので恒久扱いにしない
      if (r.status === 404 || r.status === 410) return { ok: false, permanent: true };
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

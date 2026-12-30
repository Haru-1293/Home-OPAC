/** 蔵書検索の条件組み立て。部分一致は instr を使う(D1の LIKE はパターンが50バイトまでで、長い語がエラーになる) */
import { normalizeIsbn, looksLikeIsbn } from './isbn';
import { likeEscape } from './db';
import { normalizeNdc } from './ndc';

export const SORTS = [['new', '新着順'], ['pubdate', '出版日が新しい順'], ['pubdate_asc', '出版日が古い順'], ['title', '書名順'], ['author', '著者順']] as const;
export const FIELDS = [['', 'すべて'], ['title', '書名'], ['author', '著者'], ['publisher', '出版社'], ['isbn', 'ISBN'], ['ndc', '分類']] as const;

export interface Q { f: string; ndc: string; q: string; title: string; author: string; publisher: string; isbn: string; op: 'and' | 'or'; avail: boolean; sort: string; page: number }
export function parseQuery(url: URL): Q {
  const g = (k: string) => (url.searchParams.get(k) || '').trim().slice(0, 200);
  return { f: FIELDS.some(([v]) => v === g('f')) ? g('f') : '', q: g('q'), title: g('title'), author: g('author'), publisher: g('publisher'), isbn: g('isbn'), ndc: normalizeNdc(g('ndc')),
    op: g('op') === 'or' ? 'or' : 'and', avail: g('avail') === '1', sort: SORTS.some(([v]) => v === g('sort')) ? g('sort') : 'new', page: Math.min(100_000, Math.max(1, parseInt(g('page') || '1', 10) || 1)) };
}

// 空白とカンマの有無を無視する(「夏目, 漱石」「夏目 漱石」「夏目漱石」を同じとみなす)
const squash = (s: string) => s.replace(/[\s　,，]/g, '');
const col = (c: string) => `lower(replace(replace(replace(replace(COALESCE(${c},''),' ',''),'　',''),',',''),'，',''))`;

// かなは、入力がひらがなでもカタカナでも見つかるようにする(読みはカタカナで入っていることが多い)
export const kanaVariants = (v: string) => { const n = v.normalize('NFKC'); return [...new Set([v, n.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)), n.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))])]; };
/** いずれかの列に v(かなの違いは無視)を含む条件。D1の引数は100個までなので、列はつないで1つの引数で調べる */
export function matchAny(cols: string[], v: string, binds: (string | number)[]): string {
  const all = col(cols.map((c) => `COALESCE(${c},'')`).join('||char(10)||'));
  return '(' + kanaVariants(squash(v)).map((x) => { binds.push(x); return `instr(${all}, lower(?))>0`; }).join(' OR ') + ')';
}

// 出版日は「2026-01」「2026.1」「[2026]」などが混在するので、年月日の数値にして並べる
const D = "replace(replace(replace(replace(replace(COALESCE(m.pub_date,''),'[',''),']',''),'c',''),'.','-'),'/','-')";
const PUB_KEY = `(CAST(substr(${D},1,4) AS INTEGER)*10000
  + CASE WHEN substr(${D},5,1)='-' THEN CAST(substr(${D},6) AS INTEGER) ELSE CAST(substr(${D},5,2) AS INTEGER) END*100
  + CASE WHEN substr(${D},5,1)<>'-' THEN CAST(substr(${D},7,2) AS INTEGER) WHEN instr(substr(${D},6),'-')>0 THEN CAST(substr(${D},6+instr(substr(${D},6),'-')) AS INTEGER) ELSE 0 END)`;
const ORDERS: Record<string, string> = {
  new: 'm.created_at DESC',
  pubdate: `${PUB_KEY}=0, ${PUB_KEY} DESC`,
  pubdate_asc: `${PUB_KEY}=0, ${PUB_KEY}`,
  title: "COALESCE(NULLIF(m.title_kana,''),m.title)",
  author: "m.authors='', m.authors",
};

/** 一覧の並び順(SORTS の値)を ORDER BY にする。manifestations m を対象にする */
export const orderBy = (sort: string) => (ORDERS[sort] ?? ORDERS.new) + ', m.id';

/** 公開OPAC用の検索SQL。所蔵(除籍除く)のある書誌のみ */
export function buildSearch(q: Q): { where: string; binds: (string | number)[]; order: string } {
  const conds: string[] = ["EXISTS (SELECT 1 FROM items i WHERE i.manifestation_id=m.id AND i.status<>'withdrawn')"];
  const binds: (string | number)[] = [];
  const anyOf = (cols: string[], v: string) => matchAny(cols, v, binds);
  const authorCols = ['m.authors', 'm.authors_kana'];
  const titleCols = ['m.title', 'm.title_kana', 'm.subtitle'];
  const byIsbn = (v: string) => { const n = normalizeIsbn(v); if (n) { binds.push(n); return 'm.isbn13=?'; } return anyOf(['m.isbn13', 'm.jan'], v.replace(/-/g, '')); };
  const groups: string[] = [];
  let keyword = q.q, ndc = q.ndc;
  const only = (cond: (v: string) => string) => { if (squash(keyword)) groups.push(cond(keyword)); keyword = ''; };
  // 検索タブ(f)で項目が選ばれていれば、キーワードはその項目だけを探す
  if (q.f === 'title') only((v) => anyOf(titleCols, v));
  else if (q.f === 'author') only((v) => anyOf(authorCols, v));
  else if (q.f === 'publisher') only((v) => anyOf(['m.publisher'], v));
  else if (q.f === 'isbn') only(byIsbn);
  else if (q.f === 'ndc' && normalizeNdc(keyword)) { ndc = normalizeNdc(keyword); keyword = ''; }
  const terms = keyword.split(/[\s　]+/).filter((t) => squash(t)).slice(0, 8);
  if (terms.length) {
    const per = terms.map((t) => {
      const isbn = looksLikeIsbn(t) ? normalizeIsbn(t) : null;
      const c = anyOf(['m.title', 'm.title_kana', 'm.authors', 'm.authors_kana', 'm.publisher', 'm.series', 'm.subjects', 'm.isbn13', 'm.jan'], t);
      if (isbn) { binds.push(isbn); return `(${c} OR m.isbn13=?)`; }
      return c;
    });
    groups.push('(' + per.join(q.op === 'or' ? ' OR ' : ' AND ') + ')');
  }
  if (squash(q.title)) groups.push(anyOf(titleCols, q.title));
  if (squash(q.author)) groups.push(anyOf(authorCols, q.author));
  if (squash(q.publisher)) groups.push(anyOf(['m.publisher'], q.publisher));
  if (q.isbn) groups.push(byIsbn(q.isbn));
  // プレースホルダと順番を合わせるため、キーワード群を先に、分類をその後に置く
  if (groups.length) conds.push('(' + groups.join(q.op === 'or' ? ' OR ' : ' AND ') + ')');
  if (ndc) { binds.push(likeEscape(ndc) + '%'); conds.push("m.ndc LIKE ? ESCAPE '\\'"); }
  if (q.avail) conds.push("EXISTS (SELECT 1 FROM items i WHERE i.manifestation_id=m.id AND i.status='available')");
  return { where: conds.join(' AND '), binds, order: orderBy(q.sort) };
}

/** 書籍ページの著者欄を、1人ずつの表示名と検索語に分ける */
export function splitAuthors(authors: string): { label: string; term: string }[] {
  return String(authors || '').split(/[;；]/)
    .flatMap((a) => (a.includes('／') ? a.match(/[^／]+／[^\s　]*/g) ?? [a] : [a])) // 「A／作 B／訳」
    .map((a) => a.trim()).filter(Boolean)
    .map((label) => ({ label, term: label.split('／')[0]!.replace(/,?\s*\d{4}-(\d{4})?\s*$/, '').replace(/[\s　]+(著|訳|編|監修|作|絵)$/, '').trim() || label }));
}

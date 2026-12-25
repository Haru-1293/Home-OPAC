/** 日本十進分類法(日本図書館協会)の類目・綱目と、番号の階層。3桁目より下の名称は持たない */
// 1行が1つの類。先頭が類の名称(兼 X0 の綱)、続けて X1〜X9 の綱
const TABLE = [
  '総記|図書館.図書館学|図書.書誌学|百科事典|一般論文集.一般講演集|逐次刊行物|団体|ジャーナリズム.新聞|叢書.全集.選集|貴重書.郷土資料.その他の特別コレクション',
  '哲学|哲学各論|東洋思想|西洋哲学|心理学|倫理学.道徳|宗教|神道|仏教|キリスト教',
  '歴史|日本史|アジア史.東洋史|ヨーロッパ史.西洋史|アフリカ史|北アメリカ史|南アメリカ史|オセアニア史.両極地方史|伝記|地理.地誌.紀行',
  '社会科学|政治|法律|経済|財政|統計|社会|教育|風俗習慣.民俗学.民族学|国防.軍事',
  '自然科学|数学|物理学|化学|天文学.宇宙科学|地球科学.地学|生物科学.一般生物学|植物学|動物学|医学.薬学',
  '技術.工学|建設工学.土木工学|建築学|機械工学.原子力工学|電気工学|海洋工学.船舶工学|金属工学.鉱山工学|化学工業|製造工業|家政学.生活科学',
  '産業|農業|園芸.造園|蚕糸業|畜産業.獣医学|林業|水産業|商業|運輸.交通.観光事業|通信事業',
  '芸術.美術|彫刻|絵画.書道|版画|写真.印刷|工芸|音楽.舞踊|演劇.映画|スポーツ.体育|諸芸.娯楽',
  '言語|日本語|中国語.東洋の諸言語|英語|ドイツ語|フランス語|スペイン語|イタリア語|ロシア語|その他の諸言語',
  '文学|日本文学|中国文学.東洋文学|英米文学|ドイツ文学|フランス文学|スペイン文学|イタリア文学|ロシア文学|その他の諸言語文学',
].map((r) => r.split('|'));

export const NDC_LABELS = TABLE.map((r) => r[0]!);

/** 入力や保存値を「913.68」の形にそろえる(数字以外は無視) */
export function normalizeNdc(s: string): string {
  const d = String(s ?? '').replace(/[^0-9]/g, '').slice(0, 9);
  return d.length > 3 ? d.slice(0, 3) + '.' + d.slice(3) : d;
}

export interface NdcNode { code: string; no: string; label: string }
/** 階層の1段。code は検索の前方一致に使う値、no は表示する番号(9 → 900、91 → 910) */
export function ndcNode(code: string): NdcNode {
  const c = normalizeNdc(code);
  const label = c.length === 1 ? NDC_LABELS[+c]! : c.length === 2 ? TABLE[+c[0]!]![+c[1]!]! : '';
  return { code: c, no: c.length === 1 ? c + '00' : c.length === 2 ? c + '0' : c, label };
}
/** 類 → 綱 → 3桁 → 小数点以下を1桁ずつ */
export function ndcPath(code: string): NdcNode[] {
  const d = normalizeNdc(code).replace('.', '');
  return Array.from(d, (_, i) => ndcNode(d.slice(0, i + 1)));
}
/** 1段下の分類。類・綱は全部、3桁より下は蔵書にあるものだけを返す */
export function ndcChildren(at: string, held: string[]): (NdcNode & { count: number })[] {
  const base = normalizeNdc(at).replace('.', ''), n = base.length;
  const digits = held.map((h) => normalizeNdc(h).replace('.', '')).filter((h) => h.startsWith(base) && h.length > n);
  return Array.from({ length: 10 }, (_, i) => base + i).map((child) => {
    const under = digits.filter((h) => h.startsWith(child));
    return { ...ndcNode(child), count: under.length };
  }).filter((x) => n < 2 || x.count > 0);
}

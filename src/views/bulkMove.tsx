/** 一覧の冊子にチェックを入れて、所蔵場所をまとめて変える部品(蔵書検索と書籍一覧で共通) */
import type { Child } from 'hono/jsx';
import { Csrf } from './layout';
import { LocationSelect } from './location';
import { formatControl } from '../lib/control';
import { shelfName } from '../lib/circulation';
import type { ShelfOption } from '../lib/location';

export interface Copy { mid: string; n: number; status: string; tier: number | null; sk: string | null; sn: string | null }
/** 一覧に出ている本の冊子(除籍を除く)を1回の問い合わせで取る */
export async function loadCopies(db: D1Database, ids: string[]): Promise<Copy[]> {
  if (!ids.length) return [];
  return (await db.prepare(`SELECT i.manifestation_id mid,i.control_number n,i.status,i.tier,s.kind sk,s.number sn FROM items i LEFT JOIN shelves s ON s.id=i.shelf_id
    WHERE i.status<>'withdrawn' AND i.manifestation_id IN (${ids.map(() => '?').join(',')}) ORDER BY i.control_number`).bind(...ids).all<Copy>()).results;
}
export const PickList = ({ copies }: { copies: Copy[] }) => (
  <ul class="pick sans">{copies.map((x) => (
    <li><label><input type="checkbox" name="c" value={x.n} /><span>{formatControl(x.n)}</span>
      <span class="muted">{shelfName(x.sk, x.sn) ? `${shelfName(x.sk, x.sn)}・${x.tier}段` : '場所未登録'}{x.status === 'on_loan' ? '(貸出中)' : ''}</span></label></li>))}</ul>
);
/** 一覧全体を包むフォーム。back は変更後に戻る画面 */
export const BulkMove = ({ csrf, back, shelves, children }: { csrf: string; back: string; shelves: ShelfOption[]; children?: Child }) => (
  <form method="post" action="/admin/catalog-relocate" id="bulkMove">
    <Csrf token={csrf} /><input type="hidden" name="back" value={back} />
    <label class="pickall sans" hidden><input type="checkbox" id="pickAll" />このページの冊子をすべて選択</label>
    {children}
    <div class="bulkbar sans noprint"><span id="pickCount" role="status">冊子を選んで場所を変更</span><LocationSelect shelves={shelves} name="location" /><button class="primary" type="submit" id="pickGo">場所を変更</button>
      <div class="bulkfetch"><button class="secondary" type="button" id="pickFetch" hidden>書誌情報を再取得</button><label class="checkline" hidden><input type="checkbox" id="pickOverwrite" />入力済みの項目も上書き</label></div></div>
    <div id="fetchBox" class="box sans" hidden><p id="fetchMsg" role="status" style="margin:0"></p><ul id="fetchList" style="font-size:13px"></ul><button class="secondary small" type="button" id="fetchReload" hidden>画面を更新</button></div>
  </form>
);

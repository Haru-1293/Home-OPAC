import type { ShelfOption } from '../lib/location';

/** 移動先の選択。棚と段を1つの一覧から選ぶ */
export const LocationSelect = ({ shelves, id, name }: { shelves: ShelfOption[]; id?: string; name?: string }) => (
  <select id={id} name={name} required aria-label="移動先の棚と段">
    <option value="" disabled selected>移動先を選択</option>
    <option value="none">未割り当て</option>
    {shelves.map((s) => <optgroup label={`${s.kind}${s.number}`}>{Array.from({ length: s.tiers }, (_, i) => <option value={`${s.id}:${i + 1}`}>{`${s.kind}${s.number}・${i + 1}段`}</option>)}</optgroup>)}
  </select>
);

/** 1冊の所蔵場所を変える折りたたみフォーム */
export const LocationForm = ({ control, shelves, csrf, from }: { control: number; shelves: ShelfOption[]; csrf: string; from: 'book' | 'item' }) => (
  <details class="locform"><summary>場所を変更</summary>
    <form method="post" action={`/admin/items/${control}/location`}>
      <input type="hidden" name="_csrf" value={csrf} /><input type="hidden" name="from" value={from} />
      <LocationSelect shelves={shelves} name="location" /><button class="primary small" type="submit">保存</button>
    </form>
  </details>
);

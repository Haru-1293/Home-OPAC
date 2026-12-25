import { ndcPath } from '../lib/ndc';

/** 分類の階層を、段ごとの検索リンクで表示 */
export const NdcTrail = ({ code }: { code: string }) => (
  <span class="ndctrail">{ndcPath(code).map((n, i) => <>{i > 0 && <span aria-hidden="true"> › </span>}<a href={`/catalog?ndc=${n.code}`}>{n.no}{n.label ? ` ${n.label}` : ''}</a></>)}</span>
);

/** 階層を下って分類番号を選ぶガイド。同じフォームの name="ndc" の入力欄に反映する */
export const NdcGuide = ({ search }: { search?: boolean }) => (
  <details class="ndcguide" data-ndc-guide>
    <summary>分類を階層から選ぶ</summary>
    <p class="muted">大きな分野から順に選ぶと、分類欄に番号が入ります。小数点以下も順に選べます。分類名は日本図書館協会<a href="https://www.jla.or.jp/committees/bunrui/ndc-data/" target="_blank" rel="noopener">「NDC9版データ」</a>(CC BY)の番号と名称を抜き出したものです。</p>
    <nav class="ndccrumbs" aria-label="選択中の分類"></nav>
    <div class="ndcchoices" aria-live="polite"></div>
    {search && <button type="submit" class="btn btn-primary ndcgo">この分類で検索</button>}
  </details>
);

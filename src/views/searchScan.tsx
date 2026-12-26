/** 本の裏表紙のバーコードで検索(public/searchscan.js) */
export const SearchScan = () => (
  <div class="searchscan" data-search-scan>
    <button type="button" class="btn btn-outline-primary btn-sm">バーコードで検索</button>
    <div class="cam wide" hidden><video playsinline muted></video><div class="frame wide"></div></div>
    <p class="muted" role="status"></p>
  </div>
);

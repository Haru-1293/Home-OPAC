/*
 * 画面の切り替え: リンクとフォーム送信を受け取り、ヘッダー・本文・下のタブだけを入れ替える。
 * 画面はサーバーが作るHTMLのまま。うまくいかないときやJavaScriptがないときは、普通のページ移動になる。
 *
 * 画面ごとのスクリプトは切り替えのたびに実行し直す(KEEP のものは最初の1回だけ)。
 * 途中で止めると困る処理をしている画面は、要素に data-busy を付ける(その間は普通のページ移動にする)。
 */
(function () {
  if (!window.fetch || !window.DOMParser || !history.pushState) return;
  const KEEP = /^\/(nav|app|scanner|jsQR|zxing)\.js$|^\/vendor\//;
  // 普通のページ移動にする行き先(ログインの出入り、外部へ移る認可、ファイル、印刷用の画面)
  const FULL = /^\/(auth|login|logout|cover|logo|icons|vendor)(\/|$)|^\/admin\/(backup|ndl-check|mail\/oauth|bookmarks\/print)|^\/catalog\/export|\.(tsv|csv|json|png|svg|webmanifest)$/;
  const REGIONS = ['header.site', 'main#top', 'footer.site', 'nav.tabbar'];
  const loaded = new Set([...document.querySelectorAll('script[src]')].map((s) => s.getAttribute('src')));
  let shown = location.pathname + location.search, seq = 0, aborter = null, posting = false;
  history.scrollRestoration = 'manual';

  const bar = document.createElement('div'); bar.className = 'navprogress noprint'; bar.hidden = true; document.body.appendChild(bar);
  const busy = () => !!document.querySelector('[data-busy]');
  const spa = (url) => url.origin === location.origin && !FULL.test(url.pathname);
  const remember = () => history.replaceState({ ...history.state, y: scrollY }, '');
  function note(text) {
    const d = document.createElement('div'); d.className = 'flash err toastfloat'; d.setAttribute('role', 'alert'); d.textContent = text;
    document.querySelector('main#top').prepend(d);
  }
  function runScripts(doc) {
    for (const s of doc.querySelectorAll('body > script[src]')) {
      const src = s.getAttribute('src');
      if (KEEP.test(src)) { if (loaded.has(src)) continue; loaded.add(src); }
      document.querySelectorAll(`body > script[src="${src}"]`).forEach((x) => { if (!KEEP.test(src)) x.remove(); });
      const n = document.createElement('script'); n.src = src; n.async = false; document.body.appendChild(n);
    }
  }
  /** 受け取ったHTMLで画面を入れ替える。入れ替えられない形なら false */
  function swap(doc) {
    const pairs = REGIONS.map((q) => [document.querySelector(q), doc.querySelector(q)]);
    if (!pairs[1][0] || !pairs[1][1]) return false;
    for (const [now, next] of pairs) { if (now && next) now.replaceWith(document.adoptNode(next)); else if (now) now.remove(); }
    document.title = doc.title;
    for (const q of ['meta[name=csrf]', 'link[rel=icon]', 'link[rel=apple-touch-icon]']) {
      const now = document.head.querySelector(q), next = doc.head.querySelector(q);
      if (now && next) now.replaceWith(document.adoptNode(next));
    }
    runScripts(doc);
    return true;
  }
  function scrollFor(hash, y) {
    const target = hash && document.getElementById(decodeURIComponent(hash.slice(1)));
    if (y != null) window.scrollTo({ top: y, behavior: 'instant' });
    else if (target) target.scrollIntoView({ behavior: 'instant' });
    else window.scrollTo({ top: 0, behavior: 'instant' });
  }

  /** mode: 'push'(新しい画面) / 'pop'(戻る・進む) / 'post'(フォーム送信) */
  async function load(url, mode, init, y) {
    const mine = ++seq;
    if (aborter) aborter.abort();
    aborter = init ? null : new AbortController();
    bar.hidden = false;
    let res, doc;
    try {
      res = await fetch(url.href, { credentials: 'same-origin', headers: { accept: 'text/html' }, signal: aborter ? aborter.signal : undefined, ...init });
      const html = (res.headers.get('content-type') || '').includes('text/html');
      if (!html) {
        if (!init) return location.assign(url.href);
        const text = (await res.text()).slice(0, 200); bar.hidden = true; return note(text || '処理できませんでした');
      }
      doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      // 送信は自動でやり直さない(二重に処理されないように)
      if (init) { bar.hidden = true; return note('通信に失敗しました。処理されたかを確認してから、もう一度お試しください'); }
      return location.assign(url.href);
    }
    if (mine !== seq) return;
    bar.hidden = true;
    const final = new URL(res.url || url.href);
    if (!final.hash && !res.redirected) final.hash = url.hash;
    const path = final.pathname + final.search;
    // 送信の結果が同じ画面なら、読んでいた位置を保つ
    const stay = mode === 'post' && final.pathname === location.pathname;
    const keepY = stay ? scrollY : y;
    if (!swap(doc)) return location.assign(final.href);
    if (mode === 'push') { history.pushState({}, '', path + final.hash); shown = path; }
    else if (mode === 'post' && res.redirected) { if (path !== shown) history.pushState({}, '', path + final.hash); shown = path; }
    else if (mode === 'pop') shown = path;
    scrollFor(final.hash, keepY);
    if (stay && keepY > 100) document.querySelector('main#top > .flash')?.classList.add('toastfloat');
    document.querySelector('main#top [autofocus]')?.focus({ preventScroll: true });
    document.dispatchEvent(new CustomEvent('page:load'));
  }
  window.go = (href) => {
    const url = new URL(href, location.href);
    if (!spa(url) || busy()) return location.assign(url.href);
    remember(); load(url, 'push');
  };

  // window で受けるので、画面側の処理(確認ダイアログなど)の後に動く
  window.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || a.target || a.hasAttribute('download') || a.dataset.bsToggle) return;
    const url = new URL(a.href);
    if (!spa(url) || busy() || posting) return;
    if (url.hash && url.pathname + url.search === shown) return; // 同じ画面内の移動はブラウザに任せる
    e.preventDefault(); remember(); load(url, 'push');
  });
  window.addEventListener('submit', async (e) => {
    if (e.defaultPrevented) return;
    const f = e.target, sub = e.submitter;
    if (f.target || (sub && sub.hasAttribute('formtarget'))) return;
    const method = ((sub && sub.getAttribute('formmethod')) || f.getAttribute('method') || 'get').toLowerCase();
    const url = new URL((sub && sub.getAttribute('formaction')) || f.getAttribute('action') || location.href, location.href);
    if (!spa(url) || busy() || (method !== 'get' && method !== 'post')) return;
    e.preventDefault();
    if (posting) return;
    const data = new FormData(f, sub);
    if (method === 'get') {
      url.search = new URLSearchParams([...data].filter(([, v]) => typeof v === 'string')).toString();
      remember(); return load(url, 'push');
    }
    posting = true; if (sub) sub.disabled = true;
    remember();
    try {
      await load(url, 'post', { method: 'POST', body: f.enctype === 'multipart/form-data' ? data : new URLSearchParams([...data]) });
    } finally { posting = false; if (sub) sub.disabled = false; }
  });
  window.addEventListener('popstate', (e) => {
    const url = new URL(location.href);
    if (url.pathname + url.search === shown) { if (e.state && e.state.y != null) scrollFor('', e.state.y); return; }
    if (busy() || FULL.test(url.pathname)) return location.reload();
    load(url, 'pop', undefined, (e.state && e.state.y) || 0);
  });
})();

/* 国立国会図書館に、サーバーと端末の両方から問い合わせて結果を表示する */
(function () {
  const btn = document.getElementById('ndlCheckGo'); if (!btn) return;
  const server = document.getElementById('ndlServer'), browser = document.getElementById('ndlBrowser');
  const csrf = (document.querySelector('meta[name=csrf]') || {}).content || '';
  btn.addEventListener('click', async () => {
    btn.disabled = true; server.textContent = 'サーバーから: 確認中…'; browser.textContent = 'この端末から: 確認中…';
    const fromServer = fetch('/admin/api/ndl-check', { method: 'POST', headers: { 'x-csrf-token': csrf } })
      .then((r) => r.json()).then((j) => { server.textContent = `サーバーから: ${j.result}`; })
      .catch(() => { server.textContent = 'サーバーから: 確認できませんでした'; });
    // 応答を読めるのは、相手が他のサイトからの読み取りを許可している(CORS)ときだけ
    const fromBrowser = fetch(`https://ndlsearch.ndl.go.jp/api/opensearch?isbn=${btn.dataset.isbn}&dpid=iss-ndl-opac&cnt=5`, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' })
      .then(async (r) => {
        const x = await r.text(), ndc = /dcndl:NDC(?:10|9|8)"[^>]*>\s*([0-9.]+)/.exec(x);
        browser.textContent = `この端末から: ${r.ok ? `取得できました(分類番号 ${ndc ? ndc[1] : 'なし'})` : `HTTP ${r.status}`}`;
      })
      .catch(() => { browser.textContent = 'この端末から: 読み取れませんでした(ブラウザからの直接の読み取りが許可されていないか、接続に失敗しました)'; });
    await Promise.all([fromServer, fromBrowser]); btn.disabled = false;
  });
})();

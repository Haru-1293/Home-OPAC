/* 気になった本: 裏表紙のバーコードをカメラで連続読み取りし、1冊ずつすぐに追加する */
(function () {
  const $ = (id) => document.getElementById(id);
  const btn = $('wishCamBtn'); if (!btn) return;
  const wrap = $('wishCamWrap'), video = $('wishVideo'), list = $('wishScanned');
  const csrf = (document.querySelector('meta[name=csrf]') || {}).content || '';
  const label = btn.textContent, done = new Set();
  let cam = null, starting = false, chain = Promise.resolve();
  const hint = (t) => { $('wishHint').textContent = t; };
  function add(isbn) {
    if (done.has(isbn)) return;
    done.add(isbn);
    if (navigator.vibrate) navigator.vibrate(60);
    const li = document.createElement('li'); li.textContent = `${isbn} を追加しています…`; list.prepend(li);
    const priority = document.querySelector('form[action="/my-library/wishlist/add"] [name=priority]').value;
    chain = chain.then(async () => {
      try {
        const res = await fetch('/my-library/wishlist/add-one', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ isbn, priority }) });
        const j = await res.json();
        li.textContent = j.ok ? `追加しました: ${j.title}` : `${isbn}: ${j.error}`;
        if (j.ok) $('wishReload').hidden = false; else li.className = 'ng';
      } catch (e) {
        done.delete(isbn); li.className = 'ng'; li.textContent = `${isbn}: 通信に失敗しました。もう一度読み取ってください`;
      }
    });
  }
  function stop() { cam.stop(); cam = null; wrap.hidden = true; btn.textContent = label; hint(''); }
  btn.addEventListener('click', async () => {
    if (cam) { stop(); return; }
    if (starting) return;
    starting = true;
    try {
      wrap.hidden = false; hint('カメラを起動しています…');
      cam = await window.Scanner.startIsbnCamera(video, add, { onAmbiguous: () => hint('バーコードが複数見えています。1冊ずつ枠に入れてください'), onOutside: () => hint('バーコードを枠の中に入れてください') });
      btn.textContent = 'カメラを停止'; hint('本は978か979で始まる上段、雑誌は491で始まるバーコードを枠に合わせてください。続けて何冊でも読み取れます');
    } catch (e) { wrap.hidden = true; hint('カメラを起動できませんでした。ブラウザのカメラ許可とHTTPS接続をご確認ください'); }
    starting = false;
  });
  $('wishReload').addEventListener('click', () => { location.hash = 'wishlist'; location.reload(); });
})();

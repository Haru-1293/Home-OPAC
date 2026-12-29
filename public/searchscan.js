// 本のバーコード(ISBN・雑誌)を読み取って検索する
(function () {
  for (const box of document.querySelectorAll('[data-search-scan]')) {
    const btn = box.querySelector('button'), wrap = box.querySelector('.cam'), video = box.querySelector('video'), hint = box.querySelector('[role=status]');
    let cam = null, busy = false;
    const stop = () => { if (cam) cam.stop(); cam = null; wrap.hidden = true; btn.textContent = 'バーコードで検索'; hint.textContent = ''; };
    btn.addEventListener('click', async () => {
      if (busy) return;
      if (cam) return stop();
      busy = true;
      try {
        wrap.hidden = false; hint.textContent = 'カメラを起動しています…';
        cam = await window.Scanner.startIsbnCamera(video, (code) => { stop(); (window.go || ((u) => location.assign(u)))('/catalog?f=isbn&q=' + encodeURIComponent(code)); }, { onAmbiguous: () => { hint.textContent = '複数のバーコードが見えています。1つだけ映してください'; } });
        btn.textContent = 'カメラを停止'; hint.textContent = '裏表紙の上段(978・979で始まる)のバーコードを枠に入れてください';
      } catch (e) { stop(); hint.textContent = 'カメラを起動できませんでした。ブラウザのカメラ許可をご確認ください'; }
      busy = false;
    });
    window.addEventListener('pagehide', stop);
  }
})();

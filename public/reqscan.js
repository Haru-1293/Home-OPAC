/* 購入リクエスト: 裏表紙のバーコードを1冊読み取って、ISBN欄に入れる */
(function () {
  const btn = document.getElementById('reqCamBtn'); if (!btn) return;
  const wrap = document.getElementById('reqCamWrap'), video = document.getElementById('reqVideo'), msg = document.getElementById('reqHint'), input = document.getElementById('reqIsbn');
  const label = btn.textContent; let cam = null, starting = false;
  function stop() { if (cam) cam.stop(); cam = null; wrap.hidden = true; btn.textContent = label; }
  btn.addEventListener('click', async () => {
    if (cam) { stop(); msg.textContent = ''; return; }
    if (starting) return;
    starting = true;
    try {
      wrap.hidden = false; msg.textContent = 'カメラを起動しています…';
      cam = await window.Scanner.startIsbnCamera(video, (code) => { input.value = code; stop(); msg.textContent = `${code} を読み取りました。「リクエストする」を押してください`; },
        { onAmbiguous: () => { msg.textContent = 'バーコードが複数見えています。1冊ずつ枠に入れてください'; }, onOutside: () => { msg.textContent = 'バーコードを枠の中に入れてください'; } });
      btn.textContent = 'カメラを停止'; msg.textContent = '978か979で始まる上段のバーコードを枠に合わせてください';
    } catch (e) { wrap.hidden = true; msg.textContent = 'カメラを起動できませんでした。ブラウザのカメラ許可をご確認ください'; }
    starting = false;
  });
})();

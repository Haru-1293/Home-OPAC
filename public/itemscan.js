// 管理番号の連続読み取り(カメラ自動起動 + 手入力・バーコードリーダー)
window.ItemScan = function (onCode) {
  const $ = (id) => document.getElementById(id);
  const input = $('codeIn'), video = $('camVideo'), wrap = $('camWrap'), btn = $('camBtn'), hint = $('scanHint');
  let cam = null, ctx = null, busy = false;
  const say = (t) => { hint.textContent = t; };
  function beep() {
    try { if (navigator.vibrate) navigator.vibrate(60); ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = 1100; g.gain.value = 0.06; o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.08); } catch (e) { /* 音は任意 */ }
  }
  function read(raw) {
    const code = window.Scanner.itemCode(raw);
    if (!code) return say('「' + String(raw).slice(0, 30) + '」は管理番号ではありません');
    beep(); say(code + ' を読み取りました。続けて読み取れます'); onCode(code);
  }
  async function start() {
    if (busy || cam) return;
    busy = true;
    try {
      wrap.hidden = false;
      cam = await window.Scanner.startItemCamera(video, read, { onAmbiguous: () => say('複数の本のコードが見えています。1冊ずつ映してください') });
      btn.textContent = 'カメラを停止'; say('しおりのバーコードかQRコードを枠に入れてください');
    } catch (e) { wrap.hidden = true; btn.textContent = 'カメラで読み取る'; say('カメラを起動できませんでした。ブラウザのカメラ許可をご確認ください(下の欄からも入力できます)'); }
    busy = false;
  }
  btn.addEventListener('click', () => {
    if (!cam) return start();
    cam.stop(); cam = null; wrap.hidden = true; btn.textContent = 'カメラで読み取る'; say('');
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const v = input.value.trim(); input.value = ''; if (v) read(v); } });
  if (window.matchMedia('(pointer: fine)').matches) input.focus(); // スマホではキーボードを出さない
  start();
};
/** 1冊の情報を取得。失敗は error 付きで返す */
window.ItemScan.fetch = async function (code) {
  try { const r = await fetch('/admin/api/item?code=' + encodeURIComponent(code)); return await r.json(); } catch (e) { return { ok: false, error: '通信に失敗しました。もう一度読み取ってください' }; }
};
window.ItemScan.location = (it) => (it.shelf_name && it.tier ? it.shelf_name + '・' + it.tier + '段' : '未割り当て');

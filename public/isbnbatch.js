/* ISBN連続登録: カメラ/バーコードリーダー/手入力 → 一覧 → 1冊ずつ登録(管理番号は自動採番) */
(function () {
  const $ = (id) => document.getElementById(id);
  const list = $('isbnList'); if (!list) return;
  const KEY = 'opac.isbnQueue', csrf = (document.querySelector('meta[name=csrf]') || {}).content || '';
  let rows = []; // {isbn, st:'wait'|'busy'|'ok'|'ng', msg}
  try { rows = JSON.parse(sessionStorage.getItem(KEY) || '[]').filter((r) => r.st !== 'busy').map((r) => ({ isbn: r.isbn, st: r.st, msg: r.msg || '' })); } catch (e) { rows = []; }
  const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(rows)); } catch (e) { /* 保存できなくても動作する */ } };
  const hint = (t) => { $('isbnHint').textContent = t; };
  let ctx = null;
  function beep() {
    try { if (navigator.vibrate) navigator.vibrate(60); ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = 1100; g.gain.value = 0.06; o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.08); } catch (e) { /* 音は任意 */ }
  }
  function toIsbn13(raw) {
    const s = String(raw).replace(/[\s\-‐‑–—ー]/g, '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).toUpperCase();
    if (/^\d{13}$/.test(s)) return window.Scanner.isbnOk(s) ? s : null;
    if (/^\d{9}[\dX]$/.test(s)) {
      let sum = 0; for (let i = 0; i < 10; i++) sum += (10 - i) * (s[i] === 'X' ? 10 : Number(s[i]));
      if (sum % 11) return null;
      const b = '978' + s.slice(0, 9); let t = 0; for (let i = 0; i < 12; i++) t += Number(b[i]) * (i % 2 ? 3 : 1);
      return b + ((10 - (t % 10)) % 10);
    }
    return null;
  }
  const fmt = (v) => v.replace(/^(\d{3})(\d)(\d{2,5})(\d{2,6})(\d)$/, '$1-$2-$3-$4-$5');
  function render() {
    list.textContent = '';
    if (!rows.length) { const tr = document.createElement('tr'), td = document.createElement('td'); td.colSpan = 3; td.className = 'muted'; td.textContent = 'まだ読み取っていません'; tr.appendChild(td); list.appendChild(tr); }
    rows.forEach((r, i) => {
      const tr = document.createElement('tr'); tr.className = r.st;
      const a = document.createElement('td'); a.textContent = fmt(r.isbn);
      const b = document.createElement('td'); b.textContent = r.st === 'wait' ? '待機' : r.st === 'busy' ? '登録中…' : r.msg;
      const c = document.createElement('td');
      if (r.st !== 'busy' && r.st !== 'ok') { const x = document.createElement('button'); x.type = 'button'; x.className = 'danger small'; x.textContent = '外す'; x.addEventListener('click', () => { rows.splice(i, 1); save(); render(); }); c.appendChild(x); }
      tr.append(a, b, c); list.appendChild(tr);
    });
    const wait = rows.filter((r) => r.st === 'wait' || r.st === 'ng').length, ok = rows.filter((r) => r.st === 'ok').length, ng = rows.filter((r) => r.st === 'ng').length;
    $('isbnGo').disabled = !wait || running; $('isbnClear').disabled = !rows.length || running;
    $('isbnSum').textContent = rows.length ? `${rows.length}冊(登録済み ${ok} / 失敗 ${ng})` : '';
    save();
  }
  function add(raw, via) {
    const v = toIsbn13(raw);
    if (!v) { hint(`「${String(raw).slice(0, 20)}」は正しいISBNではありません(978/979から始まる13桁、または10桁)`); return false; }
    const ex = rows.find((r) => r.isbn === v);
    if (ex) { hint(`${fmt(v)} は読み取り済みです` + (ex.st === 'ok' ? '(登録済み。同じ本をもう1冊登録するなら一覧を空にしてから)' : '')); return false; }
    rows.push({ isbn: v, st: 'wait', msg: '' }); beep(); hint(`${fmt(v)} を追加しました(${via})`); render();
    const last = list.lastElementChild; if (last) { last.classList.add('flash'); setTimeout(() => last.classList.remove('flash'), 700); }
    return true;
  }
  let running = false;
  async function go() {
    if (running) return; running = true; render();
    const shelf = $('bShelf').value, tier = $('bTier').value;
    if (shelf && !tier) { hint('棚を選んだ場合は段も指定してください'); running = false; render(); return; }
    for (const r of rows) {
      if (r.st !== 'wait' && r.st !== 'ng') continue;
      r.st = 'busy'; render();
      try {
        const res = await fetch('/admin/catalog/register-one', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ isbn: r.isbn, shelf_id: shelf, tier }) });
        const j = await res.json();
        if (j.ok) { r.st = 'ok'; r.msg = `${j.control} ${j.title}`; } else { r.st = 'ng'; r.msg = j.error || '失敗しました'; }
      } catch (e) { r.st = 'ng'; r.msg = '通信に失敗しました(再度「まとめて登録」で再試行できます)'; }
      render();
    }
    running = false; render(); hint('登録処理が終わりました。失敗した行は「まとめて登録」で再試行できます。');
  }
  $('isbnGo').addEventListener('click', go);
  $('isbnClear').addEventListener('click', () => { if (!rows.some((r) => r.st === 'wait' || r.st === 'ng') || confirm('未登録の行も含めて一覧を空にします。よろしいですか?')) { rows = []; render(); } });
  // バーコードリーダー(キーボード入力+Enter)と手入力
  const hid = $('isbnHid');
  hid.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const v = hid.value; hid.value = ''; if (v.trim()) add(v, '入力'); hid.focus(); } });
  // カメラ
  let cam = null; const btn = $('isbnCamBtn'), wrap = $('isbnCamWrap'), video = $('isbnVideo');
  btn.addEventListener('click', async () => {
    if (cam) { cam.stop(); cam = null; wrap.hidden = true; btn.textContent = 'カメラで読み取る'; return; }
    try {
      wrap.hidden = false; hint('カメラを起動しています…');
      cam = await window.Scanner.startIsbnCamera(video, (v) => add(v, 'カメラ'), { onAmbiguous: () => hint('別々のISBNが複数見えています。1冊ずつ枠に入れてください'), onOutside: () => hint('バーコードを枠の中に入れてください') });
      btn.textContent = 'カメラを停止'; hint('バーコードを枠に合わせてください。次々に読み取れます(同じ本は1回だけ追加)');
    } catch (e) { wrap.hidden = true; cam = null; hint('カメラを起動できませんでした。ブラウザのカメラ許可とHTTPS接続をご確認ください'); }
  });
  render();
})();

/* ISBN連続登録: カメラ/バーコードリーダー/手入力 → 一覧 → 10冊ずつまとめて登録(管理番号は自動採番) */
(function () {
  const $ = (id) => document.getElementById(id);
  const list = $('isbnList'); if (!list) return;
  const KEY = 'opac.isbnQueue', csrf = (document.querySelector('meta[name=csrf]') || {}).content || '';
  let rows = []; // {isbn, st:'wait'|'busy'|'ok'|'ng'|'need'(書名・雑誌名の入力待ち), msg, title, draft}
  try { rows = JSON.parse(sessionStorage.getItem(KEY) || '[]').filter((r) => r.st !== 'busy').map((r) => ({ isbn: r.isbn, st: r.st, msg: r.msg || '', title: r.title || '' })); } catch (e) { rows = []; }
  // 登録できた本は表から外し、管理番号の控えとして別の一覧に残す(新しい順)
  const DONE = 'opac.isbnDone';
  let done = [];
  try { done = JSON.parse(sessionStorage.getItem(DONE) || '[]'); } catch (e) { done = []; }
  rows = rows.filter((r) => r.st !== 'ok');
  const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(rows)); sessionStorage.setItem(DONE, JSON.stringify(done)); } catch (e) { /* 保存できなくても動作する */ } };
  const hint = (t) => { $('isbnHint').textContent = t; };
  let ctx = null;
  function beep() {
    try { if (navigator.vibrate) navigator.vibrate(60); ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = 1100; g.gain.value = 0.06; o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.08); } catch (e) { /* 音は任意 */ }
  }
  function toIsbn13(raw) {
    const s = String(raw).replace(/[\s\-‐‑–—ー]/g, '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).toUpperCase();
    const m = /^(491\d{10})(\d{5})?$/.exec(s);
    if (m) return window.Scanner.magazineOk(m[1]) ? m[1] : null;
    if (/^\d{13}$/.test(s)) return window.Scanner.isbnOk(s) ? s : null;
    if (/^\d{9}[\dX]$/.test(s)) {
      let sum = 0; for (let i = 0; i < 10; i++) sum += (10 - i) * (s[i] === 'X' ? 10 : Number(s[i]));
      if (sum % 11) return null;
      const b = '978' + s.slice(0, 9); let t = 0; for (let i = 0; i < 12; i++) t += Number(b[i]) * (i % 2 ? 3 : 1);
      return b + ((10 - (t % 10)) % 10);
    }
    return null;
  }
  const fmt = (v) => v.startsWith('491') ? v : v.replace(/^(\d{3})(\d)(\d{2,5})(\d{2,6})(\d)$/, '$1-$2-$3-$4-$5');
  function render() {
    list.textContent = '';
    list.toggleAttribute('data-busy', running);
    if (!rows.length) { const tr = document.createElement('tr'), td = document.createElement('td'); td.colSpan = 3; td.className = 'muted'; td.textContent = 'まだ読み取っていません'; tr.appendChild(td); list.appendChild(tr); }
    // 新しく読み取った本を上に表示する(登録は読み取った順なので、rows の並びは変えない)
    rows.slice().reverse().forEach((r) => {
      const tr = document.createElement('tr'); tr.className = r.st;
      const a = document.createElement('td'); a.textContent = fmt(r.isbn);
      const b = document.createElement('td'); b.textContent = r.st === 'wait' ? '待機' : r.st === 'busy' ? '登録中…' : r.msg;
      if (r.st === 'need') {
        const inp = document.createElement('input'); inp.type = 'text'; inp.maxLength = 150; const what = r.isbn.startsWith('491') ? '雑誌名' : '書名';
        inp.placeholder = what; inp.value = r.draft || ''; inp.setAttribute('aria-label', what);
        const go1 = document.createElement('button'); go1.type = 'button'; go1.className = 'primary small'; go1.textContent = 'この名前で登録'; go1.disabled = running;
        const submit = () => { if (inp.value.trim()) { r.title = inp.value.trim(); focused = null; go(r); } };
        inp.addEventListener('input', () => { r.draft = inp.value; });
        inp.addEventListener('focus', () => { focused = r.isbn; });
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); } });
        go1.addEventListener('click', submit);
        b.append(inp, go1);
        if (focused === r.isbn) setTimeout(() => inp.focus(), 0);
      }
      if (r.st === 'owned') {
        const more = document.createElement('button'); more.type = 'button'; more.className = 'primary small'; more.textContent = 'もう1冊登録'; more.disabled = running;
        more.addEventListener('click', () => { r.again = true; go(r); });
        b.append(document.createElement('br'), more);
      }
      const c = document.createElement('td');
      if (r.st !== 'busy') { const x = document.createElement('button'); x.type = 'button'; x.className = 'danger small'; x.textContent = '外す'; x.addEventListener('click', () => { rows.splice(rows.indexOf(r), 1); save(); render(); }); c.appendChild(x); }
      tr.append(a, b, c); list.appendChild(tr);
    });
    const wait = rows.filter((r) => r.st === 'wait' || r.st === 'ng').length, need = rows.filter((r) => r.st === 'need').length, owned = rows.filter((r) => r.st === 'owned').length, ng = rows.filter((r) => r.st === 'ng').length;
    $('isbnGo').disabled = !wait || running; $('isbnClear').disabled = !(rows.length || done.length) || running;
    $('isbnSum').textContent = rows.length ? `未登録 ${rows.length}冊(失敗 ${ng}${need ? ` / 名前の入力待ち ${need}` : ''}${owned ? ` / 所蔵済み ${owned}` : ''})` : '';
    $('isbnLast').textContent = done.length ? `直前の登録: ${done[0].msg}` : '';
    $('isbnDoneWrap').hidden = !done.length;
    $('isbnDoneWrap').querySelector('summary').textContent = `今回登録した本 ${done.length}冊`;
    $('isbnDone').replaceChildren(...done.map((d) => { const li = document.createElement('li'); li.textContent = d.msg; return li; }));
    save();
  }
  function add(raw, via) {
    const v = toIsbn13(raw);
    if (!v) { hint(`「${String(raw).slice(0, 20)}」は正しいISBNではありません(本は978/979の13桁か10桁、雑誌は491の13桁)`); return false; }
    const ex = rows.find((r) => r.isbn === v);
    if (ex) { hint(`${fmt(v)} は読み取り済みです`); return false; }
    // カメラに写り続けた本の二重登録を防ぐ。2冊目はリーダーか手入力で追加する
    if (via === 'カメラ' && done.some((d) => d.isbn === v)) { hint(`${fmt(v)} は登録済みです(もう1冊登録する場合は下の入力欄から)`); return false; }
    rows.push({ isbn: v, st: 'wait', msg: '' }); beep(); hint(`${fmt(v)} を追加しました(${via})`); render();
    const top = list.firstElementChild; if (top) { top.classList.add('flash'); setTimeout(() => top.classList.remove('flash'), 700); }
    return true;
  }
  let running = false, focused = null;
  const BATCH = 10; // サーバー側の上限(無料枠の外部通信50回に収まる冊数)と合わせる
  async function send(part, shelf, tier) {
    part.forEach((r) => { r.st = 'busy'; }); render();
    let results = null, error = '通信に失敗しました。「まとめて登録」で再試行できます(登録できていた本は「所蔵済み」になります)';
    try {
      const res = await fetch('/admin/catalog/register-batch', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ shelf_id: shelf, tier, items: part.map((r) => ({ isbn: r.isbn, manual_title: r.title || '', again: !!r.again })) }) });
      const j = await res.json();
      if (j.ok) results = j.results; else error = j.error || error;
    } catch (e) { /* 上の文言を表示する */ }
    part.forEach((r, i) => {
      const j = results && results[i];
      if (j && j.ok) { done.unshift({ isbn: r.isbn, msg: `${j.control} ${j.title}` }); rows.splice(rows.indexOf(r), 1); } else { r.st = j && j.need_title ? 'need' : j && j.owned ? 'owned' : 'ng'; r.msg = (j && j.error) || error; }
    });
    render();
  }
  // named: 名前を入力した行。指定時はその行と、入力待ちの雑誌の行(同じ雑誌なら自動で登録される)を送る
  async function go(named) {
    if (running) return; running = true; render();
    const shelf = $('bShelf').value, tier = $('bTier').value;
    if (shelf && !tier) { hint('棚を選んだ場合は段も指定してください'); running = false; render(); return; }
    const queue = named ? [named, ...rows.filter((r) => r !== named && r.st === 'need' && r.isbn.startsWith('491') && named.isbn.startsWith('491'))] : rows.filter((r) => r.st === 'wait' || r.st === 'ng');
    for (let i = 0; i < queue.length; i += BATCH) {
      if (queue.length > BATCH) hint(`登録しています… ${i} / ${queue.length}冊`);
      await send(queue.slice(i, i + BATCH), shelf, tier);
    }
    running = false; render(); hint('登録処理が終わりました。失敗した行は「まとめて登録」で再試行できます。');
  }
  $('isbnGo').addEventListener('click', () => go());
  $('isbnClear').addEventListener('click', () => { if (!rows.length || confirm('未登録の行を含めて一覧を空にします。よろしいですか?')) { rows = []; done = []; render(); } });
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

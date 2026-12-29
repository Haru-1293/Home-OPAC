(function () {
  const $ = (id) => document.getElementById(id);
  const input = $('codeIn'), list = $('list'), confirmBtn = $('confirmBtn'), cancelBtn = $('cancelBtn'), result = $('result'), cardName = $('cardName'), cardClear = $('cardClear');
  const csrf = document.querySelector('meta[name=csrf]')?.content || '';
  const ML = { loan: '貸出', return: '返却', renew: '延長' };
  const ST = { available: '貸出可能', on_loan: '貸出中', withdrawn: '除籍' };
  let mode = 'loan', card = null, items = []; // items: {control,title,status,loan_user_name,due_date,error}

  function ok(it) { // モード別の操作可否(最終判定はサーバー)
    if (it.error) return false;
    if (mode === 'loan') return it.status === 'available' && !!it.manifestation_id;
    return it.status === 'on_loan';
  }
  function cell(text, cls) { const td = document.createElement('td'); td.textContent = text; if (cls) td.className = cls; return td; }
  function render() {
    list.replaceChildren();
    if (!items.length) { const tr = document.createElement('tr'); const td = cell('読み取った資料がここに並びます', 'muted'); td.colSpan = 5; tr.append(td); list.append(tr); }
    items.forEach((it, i) => {
      const tr = document.createElement('tr');
      const good = ok(it);
      tr.append(cell(it.control), cell(it.title || '(書誌未登録)'), cell(it.error ? it.error : ST[it.status] + (it.loan_user_name ? '(' + it.loan_user_name + ')' : ''), good ? '' : 'err'),
        cell(good ? ML[mode] + 'できます' : (it.error ? '不可' : mode === 'loan' ? '貸出できません' : '貸出中ではありません'), good ? '' : 'err'));
      const td = document.createElement('td'); const b = document.createElement('button'); b.type = 'button'; b.className = 'danger small'; b.textContent = '削除'; b.addEventListener('click', () => { items.splice(i, 1); render(); }); td.append(b); tr.append(td); list.append(tr);
    });
    const n = items.filter(ok).length;
    confirmBtn.disabled = !n || (mode === 'loan' && !card); confirmBtn.textContent = n ? ML[mode] + 'を確定する(' + n + '冊)' : '確定する';
  }
  function setMode(m, force) {
    if (m === mode) return;
    if (!force && (items.length || card) && !confirm('未確定の読み取り結果があります。破棄してモードを切り替えますか?')) return;
    mode = m; items = []; if (m !== 'loan') clearCard(); document.querySelectorAll('#modes button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
    result.textContent = ''; render(); input.focus();
  }
  function clearCard() { card = null; cardName.textContent = '利用者の貸出カードを読み取ってください'; cardName.className = 'muted'; cardClear.hidden = true; }
  async function addItem(code) {
    const j = await (await fetch('/admin/api/item?code=' + encodeURIComponent(code))).json();
    if (!j.ok) { result.textContent = j.error; result.className = 'flash err'; return; }
    if (items.some((x) => x.control === j.item.control)) { result.textContent = j.item.control + ' は既に読み取り済みです'; result.className = 'flash err'; return; } // 同一所蔵の重複を防ぐ(同一ISBNでも別番号は別冊)
    result.textContent = ''; result.className = ''; items.push(j.item); render();
  }
  async function setCard(id) {
    const j = await (await fetch('/admin/api/card?id=' + encodeURIComponent(id))).json();
    if (!j.ok) { result.textContent = j.error; result.className = 'flash err'; return; }
    if (j.user.status !== 'active') { result.textContent = 'この利用者は貸出できません'; result.className = 'flash err'; return; }
    card = id; cardName.textContent = j.user.name + '(貸出中 ' + j.user.loans + '冊)'; cardName.className = ''; cardClear.hidden = false; result.textContent = ''; result.className = ''; render();
  }
  async function confirmAll() {
    const targets = items.filter(ok); if (!targets.length) return;
    confirmBtn.disabled = true; confirmBtn.setAttribute('data-busy', '');
    const r = await fetch('/admin/api/circulation/commit', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ mode, card, items: targets.map((t) => t.control) }) });
    const j = await r.json(); result.replaceChildren(); confirmBtn.removeAttribute('data-busy');
    if (!j.ok) { result.textContent = j.error; result.className = 'flash err'; confirmBtn.disabled = false; return; }
    result.className = '';
    j.results.forEach((x) => { const d = document.createElement('div'); d.className = 'flash ' + (x.ok ? 'ok' : 'err'); d.style.margin = '6px 0'; d.textContent = x.code + ' ' + (x.ok ? (x.title || '') + ' — ' + ML[mode] + 'しました' + (x.due ? '(返却期限 ' + x.due + ')' : '') + (x.readyFor ? ' ※予約者あり' : '') : x.error); result.append(d); });
    items = items.filter((it) => !j.results.some((x) => x.ok && x.code === it.control)); render(); // 失敗分は一覧に残す
  }
  function cancelAll() { items = []; clearCard(); result.textContent = ''; render(); input.focus(); }
  async function handle(text) {
    const p = Scanner.parse(text);
    if (p.type === 'cmd') { if (p.cmd === 'CONFIRM') return confirmAll(); if (p.cmd === 'CANCEL') return cancelAll(); return setMode(p.cmd.toLowerCase()); }
    if (p.type === 'card') return mode === 'loan' ? setCard(p.id) : (result.textContent = '貸出モードでのみ貸出カードを読み取れます', result.className = 'flash err');
    if (p.type === 'item') return addItem(p.code);
    result.textContent = '読み取れないコードです: ' + text; result.className = 'flash err';
  }
  document.querySelectorAll('#modes button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  confirmBtn.addEventListener('click', confirmAll); cancelBtn.addEventListener('click', cancelAll); cardClear.addEventListener('click', () => { clearCard(); render(); });
  Scanner.attachHid(input, handle);
  Scanner.bindCameraButton('camBtn', 'camWrap', 'camVideo', handle, { onAmbiguous: () => { result.textContent = '複数のQRが枠内にあります。1つだけ映してください。'; result.className = 'flash err'; } });
  render();
})();

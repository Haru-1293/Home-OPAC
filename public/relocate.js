(function () {
  const $ = (id) => document.getElementById(id);
  const input = $('codeIn'), panel = $('panel'), cur = $('cur'), shelfSel = $('shelfSel'), tierSel = $('tierSel'), save = $('saveBtn'), confirmEl = $('confirm'), msg = $('msg');
  const csrf = document.querySelector('meta[name=csrf]')?.content || '';
  let item = null;
  function say(t, ok) { msg.textContent = t; msg.className = 'flash ' + (ok ? 'ok' : 'err'); msg.hidden = false; }
  function reset() { item = null; panel.hidden = true; shelfSel.value = ''; tierSel.replaceChildren(new Option('先に棚を選択', '')); tierSel.disabled = true; confirmEl.textContent = ''; save.disabled = true; input.focus(); }
  async function lookup(text) {
    const p = Scanner.parse(text); msg.hidden = true;
    if (p.type !== 'item') return say('資料の管理コードではありません: ' + text, false);
    const j = await (await fetch('/admin/api/item?code=' + encodeURIComponent(p.code))).json();
    if (!j.ok) return say(j.error, false);
    if (j.item.status === 'withdrawn') return say(j.item.control + ' は除籍済みです', false);
    item = j.item; panel.hidden = false;
    cur.textContent = item.control + '　' + (item.title || '(書誌未登録)') + '　現在: ' + (item.shelf_name && item.tier ? item.shelf_name + '・' + item.tier + '段' : '所蔵場所未登録');
    shelfSel.value = ''; tierSel.replaceChildren(new Option('先に棚を選択', '')); tierSel.disabled = true; save.disabled = true; confirmEl.textContent = '';
  }
  function updateConfirm() {
    const ok = item && shelfSel.value && tierSel.value; save.disabled = !ok;
    confirmEl.textContent = ok ? '変更内容: ' + item.control + ' → ' + shelfSel.selectedOptions[0].textContent + '・' + tierSel.value + '段' : '';
  }
  shelfSel.addEventListener('change', () => {
    tierSel.replaceChildren();
    const n = Number(shelfSel.selectedOptions[0]?.dataset.tiers || 0);
    if (!n) { tierSel.append(new Option('先に棚を選択', '')); tierSel.disabled = true; } else { tierSel.append(new Option('段を選択', '')); for (let i = 1; i <= n; i++) tierSel.append(new Option(i + '段', String(i))); tierSel.disabled = false; }
    updateConfirm();
  });
  tierSel.addEventListener('change', updateConfirm);
  $('resetBtn').addEventListener('click', reset);
  save.addEventListener('click', async () => {
    save.disabled = true;
    const r = await fetch('/admin/api/relocate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ control: item.control, shelf_id: shelfSel.value, tier: Number(tierSel.value) }) });
    const j = await r.json(); say(j.ok ? j.message : j.error, j.ok); if (j.ok) reset(); else save.disabled = false;
  });
  Scanner.attachHid(input, lookup);
  Scanner.bindCameraButton('camBtn', 'camWrap', 'camVideo', lookup, { onAmbiguous: () => say('複数のQRが枠内にあります。1つだけ映してください。', false) });
})();

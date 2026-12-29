// 読み取った本を一覧にためて、まとめて移動する
(function () {
  const $ = (id) => document.getElementById(id);
  const list = $('moveList'), dest = $('dest'), move = $('moveBtn'), clear = $('clearBtn'), msg = $('msg');
  const csrf = document.querySelector('meta[name=csrf]')?.content || '';
  const KEY = 'opac.moveList';
  let rows = [], sending = false; // {code, title, where, error}
  try { rows = JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch (e) { rows = []; }
  const say = (t, ok) => { msg.textContent = t; msg.className = 'flash ' + (ok ? 'ok' : 'err'); msg.hidden = !t; };
  const cell = (text) => { const td = document.createElement('td'); td.textContent = text; return td; };
  function render() {
    list.toggleAttribute('data-busy', sending);
    list.replaceChildren(...rows.map((r) => {
      const tr = document.createElement('tr'), name = cell(r.title), where = document.createElement('div'), act = document.createElement('td'), x = document.createElement('button');
      where.className = r.error ? 'err-text' : 'muted'; where.textContent = r.error || '現在: ' + r.where; name.append(where);
      x.type = 'button'; x.className = 'danger small'; x.textContent = '外す'; x.disabled = sending;
      x.addEventListener('click', () => { rows = rows.filter((y) => y !== r); render(); });
      act.append(x); tr.append(cell(r.code), name, act); return tr;
    }));
    if (!rows.length) { const tr = document.createElement('tr'), td = cell('移動する本を続けて読み取ってください'); td.colSpan = 3; td.className = 'muted'; tr.append(td); list.append(tr); }
    move.disabled = sending || !rows.length || !dest.value; clear.disabled = sending || !rows.length;
    move.textContent = rows.length ? rows.length + '冊をまとめて変更' : 'まとめて変更';
    try { sessionStorage.setItem(KEY, JSON.stringify(rows)); } catch (e) { /* 保存できなくても動作する */ }
  }
  const pending = new Set();
  window.ItemScan(async (code) => {
    if (pending.has(code) || rows.some((r) => r.code === code)) return;
    if (rows.length >= 100) return say('一度に変更できるのは100冊までです', false);
    pending.add(code); say('', true);
    const j = await window.ItemScan.fetch(code); pending.delete(code);
    if (!j.ok) return say(j.error, false);
    if (j.item.status === 'withdrawn') return say(code + ' は除籍済みです', false);
    rows.unshift({ code, title: j.item.title || '(書誌未登録)', where: window.ItemScan.location(j.item) }); render();
  });
  dest.addEventListener('change', render);
  clear.addEventListener('click', () => { rows = []; say('', true); render(); });
  move.addEventListener('click', async () => {
    sending = true; render();
    try {
      const res = await fetch('/admin/api/relocate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ controls: rows.map((r) => r.code), location: dest.value }) });
      const j = await res.json();
      if (!j.ok) say(j.error, false);
      else {
        const failed = new Map(j.results.filter((r) => !r.ok).map((r) => [r.control, r.error]));
        const done = j.results.length - failed.size;
        rows = rows.filter((r) => failed.has(r.code)).map((r) => ({ ...r, error: failed.get(r.code) }));
        say(done + '冊を「' + j.label + '」に変更しました' + (failed.size ? '(失敗 ' + failed.size + '冊は一覧に残っています)' : ''), !failed.size);
      }
    } catch (e) { say('通信に失敗しました。もう一度お試しください', false); }
    sending = false; render();
  });
  render();
})();

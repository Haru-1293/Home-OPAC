(function () {
  const input = document.getElementById('codeIn'), out = document.getElementById('out'), msg = document.getElementById('msg');
  const S = { available: '貸出可能', on_loan: '貸出中', withdrawn: '除籍' };
  function row(k, v) { const d = document.createElement('div'); const b = document.createElement('strong'); b.textContent = k + ':'; d.append(b, ' ', v); return d; }
  async function lookup(text) {
    const p = Scanner.parse(text); msg.hidden = true;
    if (p.type !== 'item') { msg.textContent = '資料の管理コードではありません: ' + text; msg.hidden = false; return; }
    const r = await fetch('/admin/api/item?code=' + encodeURIComponent(p.code)); const j = await r.json();
    if (!j.ok) { out.hidden = true; msg.textContent = j.error; msg.hidden = false; return; }
    const it = j.item; out.replaceChildren(); out.hidden = false;
    out.append(row('管理番号', it.control), row('書名', it.title || '(書誌未登録)'), row('ISBN', it.isbn13 || ''), row('貸出状態', S[it.status] + (it.loan_user_name ? '(' + it.loan_user_name + ' / 返却期限 ' + it.due_date + ')' : '')),
      row('所蔵場所', it.shelf_name && it.tier ? it.shelf_name + '・' + it.tier + '段' : '所蔵場所未登録'));
    const a = document.createElement('a'); a.href = '/admin/items/' + it.control; a.className = 'secondary small'; a.textContent = '詳細を開く'; out.append(a);
  }
  Scanner.attachHid(input, lookup);
  Scanner.bindCameraButton('camBtn', 'camWrap', 'camVideo', lookup, { onAmbiguous: () => { msg.textContent = '複数のQRが枠内にあります。1つだけ映してください。'; msg.hidden = false; } });
})();

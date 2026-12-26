// 読み取った本を新しい順にカードで積む
(function () {
  const out = document.getElementById('out');
  const S = { available: '貸出可能', on_loan: '貸出中', withdrawn: '除籍' };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const link = (href, text) => { const a = el('a', 'secondary small', text); a.href = href; return a; };
  window.ItemScan(async (code) => {
    const j = await window.ItemScan.fetch(code);
    const card = el('article', 'scanned'); card.dataset.code = code;
    if (!j.ok) { card.append(el('p', 'flash err', j.error)); }
    else {
      const it = j.item;
      if (it.mid) { const img = el('img', 'cover'); img.src = '/cover/' + it.mid; img.alt = ''; card.append(img); }
      const body = el('div');
      body.append(el('p', 'where', window.ItemScan.location(it)), el('h2', '', it.title || '(書誌未登録)'));
      const dl = el('dl');
      for (const [k, v] of [['管理番号', it.control], ['状態', S[it.status] + (it.loan_user_name ? '(' + it.loan_user_name + ' / 返却期限 ' + it.due_date + ')' : '')], ['著者', it.authors], ['出版社', it.publisher], ['出版日', it.pub_date], ['ISBN', it.isbn13], ['分類', it.ndc], ['シリーズ', it.series], ['請求記号', it.call_number]]) {
        if (v) dl.append(el('dt', '', k), el('dd', '', v));
      }
      const links = el('div', 'hrow'); links.append(link('/admin/items/' + it.control, 'この1冊を管理'));
      if (it.mid) links.append(link('/books/' + it.mid, '書籍ページ'));
      body.append(dl, links); card.append(body);
    }
    out.querySelector('[data-code="' + code + '"]')?.remove();
    out.prepend(card);
  });
})();

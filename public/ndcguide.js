// 分類(NDC)を階層から選ぶ
(() => {
  for (const box of document.querySelectorAll('[data-ndc-guide]')) {
    const input = box.closest('form')?.querySelector('input[name=ndc]');
    const crumbs = box.querySelector('.ndccrumbs'), list = box.querySelector('.ndcchoices');
    if (!input || !crumbs || !list) continue;
    let latest = 0;
    const button = (text, onClick) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.addEventListener('click', onClick); return b;
    };
    const note = (text) => { const p = document.createElement('p'); p.className = 'muted'; p.textContent = text; return p; };
    async function show(at) {
      const seq = ++latest;
      let data;
      try {
        const r = await fetch('/catalog/ndc.json?at=' + encodeURIComponent(at));
        if (!r.ok) throw new Error(String(r.status));
        data = await r.json();
      } catch {
        if (seq === latest) list.replaceChildren(note('分類を読み込めませんでした。'), button('もう一度読み込む', () => show(at)));
        return;
      }
      if (seq !== latest) return;
      const name = (n) => (n.label ? n.no + ' ' + n.label : n.no);
      const pick = (code) => { input.value = code; show(code); };
      crumbs.replaceChildren(button('すべての分類', () => pick('')), ...data.path.map((n) => button(name(n), () => pick(n.code))));
      crumbs.lastElementChild.setAttribute('aria-current', 'true');
      list.replaceChildren(...data.children.map((n) => {
        const b = button(name(n), () => pick(n.code));
        const count = document.createElement('span'); count.textContent = n.count + '冊'; b.append(count);
        if (!n.count) b.className = 'empty';
        return b;
      }));
      if (!data.children.length) list.replaceChildren(note('これより細かい分類の蔵書はありません。番号を直接入力することもできます。'));
    }
    let loaded = false;
    box.addEventListener('toggle', () => { if (box.open && !loaded) { loaded = true; show(input.value); } });
    input.addEventListener('change', () => { if (loaded) show(input.value); });
  }
})();

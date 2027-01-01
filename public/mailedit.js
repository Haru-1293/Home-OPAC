/* メール本文の入力欄を Toast UI Editor にする。HTMLを直接書くこともできる。プレビューも表示する */
(function () {
  const boxes = [...document.querySelectorAll('.mailbody')]; if (!boxes.length) return;
  const csrf = (document.querySelector('meta[name=csrf]') || {}).content || '';
  const VENDOR = '/vendor/toastui-editor';
  function loadEditor() {
    if (!document.querySelector(`link[href="${VENDOR}.css"]`)) {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = VENDOR + '.css'; document.head.appendChild(l);
    }
    if (window.ToastEditor) return Promise.resolve();
    return (window.toastLoading ||= new Promise((ok, ng) => {
      const s = document.createElement('script'); s.src = VENDOR + '.js'; s.onload = ok; s.onerror = () => { window.toastLoading = null; ng(); }; document.body.appendChild(s);
    }));
  }

  loadEditor().then(() => boxes.forEach((box) => {
    if (!box.isConnected) return; // 読み込み中に別の画面へ移った
    const area = box.querySelector('textarea'), host = box.querySelector('.editorhost'), format = box.querySelector('input[name=format]');
    const bar = box.querySelector('.modebar'), form = box.closest('form'), preview = form.querySelector('.mailpreview');
    let mode = '', editor = null;
    // いまの本文(HTML)
    const value = () => (mode === 'editor' ? (editor.getMarkdown().trim() ? editor.getHTML() : '') : area.value);
    function setMode(next, initial) {
      if (next === mode) return;
      const current = mode ? value() : initial;
      mode = next; box.dataset.mode = next;
      bar.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === next)));
      area.hidden = next === 'editor'; host.hidden = next !== 'editor';
      if (next === 'editor') {
        editor ||= new window.ToastEditor({ el: host, height: '340px', initialEditType: 'wysiwyg', previewStyle: 'tab', language: 'ja-JP', usageStatistics: false, autofocus: false,
          toolbarItems: [['heading', 'bold', 'italic', 'strike'], ['hr', 'quote'], ['ul', 'ol'], ['table', 'link'], ['code', 'codeblock']] });
        editor.setHTML(current, false);
      } else area.value = current;
    }
    bar.hidden = false;
    // 保存されている内容がふつうの文章なら、段落にしてから開く
    const start = format.value === 'html' || !area.value ? area.value : area.value.split(/\n{2,}/).map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p>`).join('');
    format.value = 'html';
    setMode(box.dataset.mode === 'html' ? 'html' : 'editor', start);
    bar.addEventListener('click', (e) => { const b = e.target.closest('button[data-m]'); if (b) setMode(b.dataset.m); });

    // 送信の直前に、エディターの内容を本文の欄へ書き戻す(nav.js が送る前に動く)
    form.addEventListener('submit', (e) => {
      area.value = value();
      let m = form.querySelector('input[name=mode]');
      if (!m) { m = document.createElement('input'); m.type = 'hidden'; m.name = 'mode'; form.appendChild(m); }
      m.value = mode;
      // 本文が空の送信は、テンプレートを選んでいなければサーバーが断る
      if (!area.value.trim() && e.submitter && e.submitter.formAction.includes('/auto/')) { e.preventDefault(); alert('本文を入力してください'); }
    });

    if (preview) {
      const btn = preview.querySelector('[data-preview]'), frame = preview.querySelector('iframe');
      btn.hidden = false;
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const r = await fetch('/admin/api/mail/preview', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ subject: form.elements.subject.value, body: value(), format: 'html' }) });
          const j = await r.json(); frame.srcdoc = j.html; frame.hidden = false;
        } catch (e) { alert('プレビューを表示できませんでした'); }
        btn.disabled = false;
      });
    }

    // 保存したテンプレートを選んだら、件名と本文に読み込む
    const pick = form.querySelector('#tplPick');
    if (pick) pick.addEventListener('change', () => {
      const o = pick.selectedOptions[0]; if (!o || !o.value) return;
      form.elements.subject.value = o.dataset.subject;
      if (mode === 'editor') editor.setHTML(o.dataset.body, false); else area.value = o.dataset.body;
    });
  })).catch(() => { /* 読み込めないときは、そのままの入力欄を使う */ });
})();

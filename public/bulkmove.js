/* 検索結果・書籍一覧の一括操作: 選んだ冊数を示し、1冊以上選んだときだけ操作欄を出す(場所の変更はJSがなくても送信できる) */
(function () {
  const form = document.getElementById('bulkMove'); if (!form) return;
  const all = document.getElementById('pickAll'), bar = form.querySelector('.bulkbar'), count = document.getElementById('pickCount');
  const boxes = [...form.querySelectorAll('input[name=c]')];
  function update() {
    const n = boxes.filter((b) => b.checked).length;
    bar.hidden = !n; count.textContent = `${n}冊を選択中`;
    all.checked = n > 0 && n === boxes.length; all.indeterminate = n > 0 && n < boxes.length;
  }
  all.parentElement.hidden = false;
  all.addEventListener('change', () => { boxes.forEach((b) => { b.checked = all.checked; }); update(); });
  form.addEventListener('change', (e) => { if (e.target.name === 'c') update(); });
  window.addEventListener('pageshow', update); // 「戻る」でチェックが復元された場合にも合わせる
  update();

  // 書誌情報のまとめて再取得
  const go = document.getElementById('pickFetch'), over = document.getElementById('pickOverwrite');
  const box = document.getElementById('fetchBox'), msg = document.getElementById('fetchMsg'), list = document.getElementById('fetchList'), reload = document.getElementById('fetchReload');
  if (!go) return;
  go.hidden = false; over.parentElement.hidden = false;
  const csrf = (document.querySelector('meta[name=csrf]') || {}).content || '';
  reload.addEventListener('click', () => (window.go || ((u) => { location.href = u; }))(location.pathname + location.search));
  go.addEventListener('click', async () => {
    const codes = boxes.filter((b) => b.checked).map((b) => b.value);
    if (!codes.length) return;
    if (over.checked && !confirm('手で直した内容も、取得した内容で置き換えます。よろしいですか?')) return;
    go.disabled = true; go.setAttribute('data-busy', ''); box.hidden = false; reload.hidden = true; list.textContent = '';
    let after = '', seen = 0, updated = 0;
    try {
      do {
        msg.textContent = `取得しています…(${seen}冊まで完了)。時間がかかることがあります。`;
        const res = await fetch('/admin/api/refetch', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ codes, after, overwrite: over.checked }) });
        const j = await res.json(); if (!j.ok) throw new Error();
        for (const r of j.results) {
          seen++; if (r.updated) updated++;
          const li = document.createElement('li');
          li.textContent = `${r.title}: ${r.updated ? `${r.updated}を更新` : r.updated === '' ? '変更なし' : ''}${r.reason ? `${r.updated !== undefined ? ' / ' : ''}${r.reason}` : ''}`;
          list.appendChild(li);
        }
        after = j.next;
      } while (after);
      msg.textContent = `${seen}冊を調べ、${updated}冊を更新しました。`;
    } catch (e) { msg.textContent = `通信に失敗しました(${updated}冊を更新)。もう一度お試しください。`; }
    go.disabled = false; go.removeAttribute('data-busy'); reload.hidden = false;
  });
})();

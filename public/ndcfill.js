/* 分類番号(NDC)・読み・価格がない本をまとめて取得する */
(function () {
  const btn = document.getElementById('ndcGo'); if (!btn) return;
  const msg = document.getElementById('ndcMsg'), ng = document.getElementById('ndcNg');
  const csrf = (document.querySelector('meta[name=csrf]') || {}).content || '';
  btn.addEventListener('click', async () => {
    btn.disabled = true; btn.setAttribute('data-busy', ''); ng.textContent = '';
    const total = Number(btn.dataset.total); let after = '', seen = 0, got = 0;
    try {
      do {
        msg.textContent = `取得しています… ${seen} / ${total}冊`;
        const res = await fetch('/admin/api/ndc-fill', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ after }) });
        const j = await res.json(); if (!j.ok) throw new Error();
        for (const r of j.results) {
          seen++;
          if (r.added) got++; else { const li = document.createElement('li'); li.textContent = `${r.title}: ${r.reason}`; ng.appendChild(li); }
        }
        // 続けて通信に失敗するときは、相手に負担をかけないよう止める
        if (j.results.length && j.results.every((r) => r.error)) { msg.textContent = `通信に失敗するため中断しました(${got}冊に追加)。時間をおいてお試しください。`; btn.disabled = false; btn.removeAttribute('data-busy'); return; }
        after = j.next;
      } while (after);
      msg.textContent = `${got}冊に情報を追加しました。${seen - got ? `${seen - got}冊は取得できませんでした(下の一覧)。` : ''}`;
    } catch (e) { msg.textContent = `通信に失敗しました(${got}冊に追加)。もう一度お試しください。`; }
    btn.disabled = false; btn.removeAttribute('data-busy');
  });
})();

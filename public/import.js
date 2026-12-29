(function () {
  const job = document.getElementById('job'); if (!job) return;
  const btn = document.getElementById('runBtn'), msg = document.getElementById('runMsg'), bar = document.getElementById('bar'), prog = document.getElementById('progress');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    btn.disabled = true; job.setAttribute('data-busy', ''); let stalls = 0;
    for (;;) {
      let j;
      try { const r = await fetch('/admin/api/import/' + job.dataset.job + '/step', { method: 'POST', headers: { 'x-csrf-token': job.dataset.csrf } }); j = await r.json(); }
      catch (e) { if (++stalls > 5) { msg.textContent = '通信エラーが続いたため中断しました。再度「登録を実行」を押すと続きから再開します。'; btn.disabled = false; job.removeAttribute('data-busy'); return; } await new Promise((r) => setTimeout(r, 1500)); continue; }
      stalls = 0; prog.textContent = '全' + j.total + '件 / 完了' + j.done + ' / 保留' + j.held + ' / 失敗' + j.failed; bar.value = j.done + j.held + j.failed; msg.textContent = '処理中…(残り ' + j.pending + ' 件)';
      if (!j.pending) { msg.textContent = '完了しました。結果を表示します'; location.reload(); return; }
    }
  });
})();

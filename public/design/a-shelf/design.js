// 書架: 背表紙にふれる/フォーカス/タップで、下の情報パネルに表紙と状態を出す
(() => {
  const info = document.querySelector('[data-info]');
  if (!info) return;
  const empty = info.querySelector('.info-empty'), body = info.querySelector('.info-body');
  const img = body.querySelector('.info-cover'), a = body.querySelector('.info-title'), au = body.querySelector('.info-author'), st = body.querySelector('.info-state');
  let cur = null;
  const show = (el) => {
    if (cur === el) return;
    if (cur) cur.classList.remove('on');
    cur = el; el.classList.add('on');
    img.src = el.dataset.cover; a.textContent = el.dataset.title; a.href = el.dataset.href;
    au.textContent = el.dataset.author; st.textContent = el.dataset.state; st.dataset.out = el.dataset.state === '貸出中' ? '1' : '';
    empty.hidden = true; body.hidden = false;
  };
  document.querySelectorAll('.spine').forEach((s) => {
    s.addEventListener('mouseenter', () => show(s));
    s.addEventListener('focus', () => show(s));
    // タッチ端末: 1回目のタップで情報を出し、2回目で詳細ページへ
    s.addEventListener('click', (e) => { if (matchMedia('(hover:none)').matches && cur !== s) { e.preventDefault(); show(s); } });
  });
})();

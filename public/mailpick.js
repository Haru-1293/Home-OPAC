/* メール配信: 利用者を検索して選ぶ */
(function () {
  const box = document.getElementById('userPick'); if (!box) return;
  const aud = document.getElementById('audience'), q = document.getElementById('pickSearch'), count = document.getElementById('pickCount');
  const show = () => { box.hidden = aud.value !== 'selected'; };
  aud.addEventListener('change', show); show();
  q.addEventListener('input', () => {
    const s = q.value.trim().toLowerCase();
    box.querySelectorAll('li').forEach((li) => { li.hidden = !li.dataset.q.includes(s); });
  });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  box.addEventListener('change', () => { count.textContent = box.querySelectorAll('input[name=u]:checked').length; });
})();

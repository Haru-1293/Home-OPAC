// 「さがす」タブ: トップでは検索欄にフォーカスする
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-focus]');
  const el = a && document.getElementById(a.dataset.focus);
  if (!el) return;
  e.preventDefault(); el.scrollIntoView({ block: 'center' }); el.focus();
});

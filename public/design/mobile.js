// 「さがす」タブ: 検索欄へ移動してキーボードを出す
document.querySelectorAll('[data-focus]').forEach((a) => a.addEventListener('click', (e) => {
  const el = document.getElementById(a.dataset.focus); if (!el) return;
  e.preventDefault(); window.scrollTo(0, 0); el.focus({ preventScroll: true });
}));

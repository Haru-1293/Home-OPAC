// 共通の小さなUI挙動(CSP対策でインラインスクリプトは使わない)
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-print]'); if (t) { e.preventDefault(); window.print(); }
});
document.addEventListener('submit', (e) => {
  const f = e.target.closest('form[data-confirm]'); if (f && !confirm(f.dataset.confirm)) e.preventDefault();
});

// 夜の閲覧室: 検索まわりの灯りがポインタに寄る(動きを減らす設定のときは固定)
(() => {
  const lamp = document.querySelector('[data-lamp]');
  if (!lamp || matchMedia('(prefers-reduced-motion:reduce)').matches || matchMedia('(hover:none)').matches) return;
  let tx = 50, ty = 45, x = 50, y = 45, raf = 0;
  const tick = () => {
    x += (tx - x) * 0.08; y += (ty - y) * 0.08;
    lamp.style.setProperty('--mx', x.toFixed(2) + '%'); lamp.style.setProperty('--my', y.toFixed(2) + '%');
    raf = Math.abs(tx - x) + Math.abs(ty - y) > 0.05 ? requestAnimationFrame(tick) : 0;
  };
  lamp.addEventListener('pointermove', (e) => {
    const r = lamp.getBoundingClientRect();
    tx = ((e.clientX - r.left) / r.width) * 100; ty = ((e.clientY - r.top) / r.height) * 100;
    if (!raf) raf = requestAnimationFrame(tick);
  });
})();

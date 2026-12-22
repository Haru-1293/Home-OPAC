// 案C: タブバーの現在位置(#card など)をハッシュで補助。それ以外は静的。
(() => {
  const tabs = document.querySelectorAll('.tabbar a');
  const mark = () => tabs.forEach((a) => { if (a.getAttribute('href') === '/my-library#card') a.toggleAttribute('data-hash', location.hash === '#card' && location.pathname === '/my-library'); });
  mark(); addEventListener('hashchange', mark);
})();

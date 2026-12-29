// 招待コード入力値をログインボタンのURLへ反映
(function () {
  const input = document.querySelector('#loginForm input[name=invite]');
  const ret = document.querySelector('#loginForm input[name=return]');
  function sync() {
    document.querySelectorAll('a[data-provider]').forEach((a) => {
      const u = new URL(a.getAttribute('href'), location.origin);
      if (input.value.trim()) u.searchParams.set('invite', input.value.trim()); else u.searchParams.delete('invite');
      a.setAttribute('href', u.pathname + u.search);
    });
  }
  input?.addEventListener('input', sync); sync();
})();

/* 検索結果の一括場所変更: 選んだ冊数を示し、1冊以上選んだときだけ操作欄を出す(JSがなくても送信はできる) */
(function () {
  const form = document.getElementById('bulkMove'); if (!form) return;
  const all = document.getElementById('pickAll'), bar = form.querySelector('.bulkbar'), count = document.getElementById('pickCount');
  const boxes = [...form.querySelectorAll('input[name=c]')];
  function update() {
    const n = boxes.filter((b) => b.checked).length;
    bar.hidden = !n; count.textContent = `${n}冊を選択中`;
    all.checked = n > 0 && n === boxes.length; all.indeterminate = n > 0 && n < boxes.length;
  }
  all.parentElement.hidden = false;
  all.addEventListener('change', () => { boxes.forEach((b) => { b.checked = all.checked; }); update(); });
  form.addEventListener('change', (e) => { if (e.target.name === 'c') update(); });
  window.addEventListener('pageshow', update); // 「戻る」でチェックが復元された場合にも合わせる
  update();
})();

/* ロゴの画像を選んだら、512×512の正方形PNG(余白は白)に作り直してから送る */
(function () {
  const input = document.getElementById('logoFile'), msg = document.getElementById('logoMsg'), btn = document.getElementById('logoSave');
  if (!input) return;
  input.addEventListener('change', async () => {
    const file = input.files[0]; if (!file) return;
    btn.disabled = true; msg.textContent = '画像を調整しています…';
    try {
      const img = await createImageBitmap(file), size = 512, k = Math.min(size / img.width, size / img.height);
      const cv = document.createElement('canvas'); cv.width = cv.height = size;
      const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.imageSmoothingQuality = 'high';
      g.drawImage(img, (size - img.width * k) / 2, (size - img.height * k) / 2, img.width * k, img.height * k);
      const blob = await new Promise((ok) => cv.toBlob(ok, 'image/png'));
      const dt = new DataTransfer(); dt.items.add(new File([blob], 'logo.png', { type: 'image/png' })); input.files = dt.files;
      msg.textContent = '「ロゴを保存」を押すと反映されます。';
    } catch (e) { msg.textContent = 'この画像は読み込めませんでした。PNGかJPEGの画像を選んでください。'; input.value = ''; }
    btn.disabled = false;
  });
})();

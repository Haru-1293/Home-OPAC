/* 読み取り共通: QRカメラ(枠内のみ・複数候補は確定しない) / USB HID(Code 128 + Enter) */
(function () {
  const CMD = /^CMD-(LOAN|RETURN|RENEW|CONFIRM|CANCEL)$/;
  const CARD = /^U[A-HJ-NP-Z2-9]{11}$/;
  function parse(raw) {
    const t = String(raw || '').trim();
    if (!t) return { type: 'empty' };
    if (CMD.test(t)) return { type: 'cmd', cmd: t.slice(4) };
    if (CARD.test(t)) return { type: 'card', id: t };
    try { const u = new URL(t); const m = /^\/i\/(B?\d{1,9})$/i.exec(u.pathname); if (m) return { type: 'item', code: m[1] }; } catch (e) { /* URLではない */ }
    if (/^B?\d{1,9}$/i.test(t)) return { type: 'item', code: t };
    return { type: 'unknown', text: t };
  }
  function attachHid(input, onText) {
    // HIDリーダーはキー入力+Enterで送出。連続スキャンのため送信後に即クリアしてフォーカス復帰
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); const v = input.value; input.value = ''; if (v.trim()) onText(v.trim()); input.focus(); }
    });
    document.addEventListener('click', (e) => { const t = e.target; if (t && !/^(INPUT|SELECT|TEXTAREA|BUTTON|A|OPTION)$/.test(t.tagName)) input.focus(); });
  }
  function loadJsQR() {
    return new Promise((res, rej) => {
      if (window.jsQR) return res(window.jsQR);
      const s = document.createElement('script'); s.src = '/jsQR.js'; s.onload = () => res(window.jsQR); s.onerror = rej; document.head.appendChild(s);
    });
  }
  const inside = (pts, r) => pts.every((p) => p.x >= r.x && p.x <= r.x + r.s && p.y >= r.y && p.y <= r.y + r.s);
  async function startCamera(video, onText, hooks) {
    hooks = hooks || {};
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    video.srcObject = stream; await video.play();
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
    const detector = 'BarcodeDetector' in window ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
    const jsQR = detector ? null : await loadJsQR();
    let stopped = false, last = '', lastAt = 0, busy = false;
    async function tick() {
      if (stopped) return;
      if (!busy && video.videoWidth) {
        busy = true;
        try {
          const vw = video.videoWidth, vh = video.videoHeight, side = Math.min(vw, vh);
          const sq = { x: (vw - side) / 2, y: (vh - side) / 2, s: side };
          const fs = side * 0.7, frame = { x: sq.x + (side - fs) / 2, y: sq.y + (side - fs) / 2, s: fs }; // 中央の正方形枠
          let cands = [];
          if (detector) {
            const found = await detector.detect(video);
            cands = found.filter((f) => f.cornerPoints && f.cornerPoints.length === 4 && inside(f.cornerPoints, frame)).map((f) => f.rawValue);
            if (found.length > cands.length && hooks.onOutside) hooks.onOutside();
          } else {
            canvas.width = Math.round(frame.s); canvas.height = Math.round(frame.s);
            ctx.drawImage(video, frame.x, frame.y, frame.s, frame.s, 0, 0, canvas.width, canvas.height);
            let img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const r1 = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
            if (r1) {
              cands.push(r1.data);
              // 検出領域を塗りつぶして2つ目の候補を探す(複数候補は確定しない)
              const L = r1.location, xs = [L.topLeftCorner.x, L.topRightCorner.x, L.bottomLeftCorner.x, L.bottomRightCorner.x], ys = [L.topLeftCorner.y, L.topRightCorner.y, L.bottomLeftCorner.y, L.bottomRightCorner.y];
              ctx.fillStyle = '#808080'; ctx.fillRect(Math.min(...xs) - 4, Math.min(...ys) - 4, Math.max(...xs) - Math.min(...xs) + 8, Math.max(...ys) - Math.min(...ys) + 8);
              img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const r2 = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
              if (r2) cands.push(r2.data);
            }
          }
          const uniq = [...new Set(cands)];
          if (uniq.length > 1) { if (hooks.onAmbiguous) hooks.onAmbiguous(); }
          else if (uniq.length === 1) { const now = Date.now(); if (uniq[0] !== last || now - lastAt > 2500) { last = uniq[0]; lastAt = now; onText(uniq[0]); } else lastAt = now; }
        } catch (e) { /* フレーム単位の失敗は無視 */ }
        busy = false;
      }
      setTimeout(() => requestAnimationFrame(tick), 120);
    }
    tick();
    return { stop() { stopped = true; stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; } };
  }
  function bindCameraButton(btnId, wrapId, videoId, onText, hooks) {
    const btn = document.getElementById(btnId), wrap = document.getElementById(wrapId), video = document.getElementById(videoId); let cam = null;
    if (!btn) return;
    btn.addEventListener('click', async () => {
      if (cam) { cam.stop(); cam = null; wrap.hidden = true; btn.textContent = 'カメラで読み取る'; return; }
      try { wrap.hidden = false; cam = await startCamera(video, onText, hooks); btn.textContent = 'カメラを停止'; }
      catch (e) { wrap.hidden = true; alert('カメラを起動できませんでした。ブラウザのカメラ許可とHTTPS接続をご確認ください。'); }
    });
  }
  window.Scanner = { parse, attachHid, startCamera, bindCameraButton };
})();

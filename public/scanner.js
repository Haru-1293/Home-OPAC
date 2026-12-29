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
    const refocus = (e) => {
      if (!input.isConnected) return document.removeEventListener('click', refocus);
      const t = e.target; if (t && !/^(INPUT|SELECT|TEXTAREA|BUTTON|A|OPTION)$/.test(t.tagName)) input.focus();
    };
    document.addEventListener('click', refocus);
  }
  function loadJsQR() {
    return new Promise((res, rej) => {
      if (window.jsQR) return res(window.jsQR);
      const s = document.createElement('script'); s.src = '/jsQR.js'; s.onload = () => res(window.jsQR); s.onerror = rej; document.head.appendChild(s);
    });
  }
  // 起動中や読み取り中に画面が切り替わった場合は、カメラを放す
  const gone = (stream) => { stream.getTracks().forEach((t) => t.stop()); return { stop() {} }; };
  // 映像をつなぐ。起動の途中で画面が切り替わると play() は失敗するか終わらないことがあるので、切り替え時にも止める
  const open = new Set();
  document.addEventListener('page:load', () => open.forEach((o) => { if (!o.video.isConnected) { gone(o.stream); open.delete(o); } }));
  async function attach(video, stream) {
    if (!video.isConnected) return false;
    open.add({ video, stream });
    try { video.srcObject = stream; await video.play(); }
    catch (e) { gone(stream); if (video.isConnected) throw e; }
    return video.isConnected;
  }
  const inside = (pts, r) => pts.every((p) => p.x >= r.x && p.x <= r.x + r.s && p.y >= r.y && p.y <= r.y + r.s);
  async function startCamera(video, onText, hooks) {
    hooks = hooks || {};
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    if (!(await attach(video, stream))) return gone(stream);
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
    const detector = 'BarcodeDetector' in window ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
    const jsQR = detector ? null : await loadJsQR();
    let stopped = false, last = '', lastAt = 0, busy = false;
    async function tick() {
      if (stopped) return;
      if (!video.isConnected) { stopped = true; gone(stream); return; } // 画面を切り替えたらカメラを止める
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

  /* ---- ISBN(EAN-13)バーコード: 横長の枠内のみ・複数の別ISBNが見えたら確定しない ---- */
  // 雑誌の定期刊行物コード(491で始まる13桁)
  function magazineOk(s) {
    if (!/^491\d{10}$/.test(s)) return false;
    let t = 0; for (let i = 0; i < 12; i++) t += Number(s[i]) * (i % 2 ? 3 : 1);
    return (10 - (t % 10)) % 10 === Number(s[12]);
  }
  const bookOrMagazine = (s) => isbnOk(s) || magazineOk(s);
  function isbnOk(v) {
    if (!/^97[89]\d{10}$/.test(v)) return false;
    let sum = 0; for (let i = 0; i < 12; i++) sum += Number(v[i]) * (i % 2 ? 3 : 1);
    return (10 - (sum % 10)) % 10 === Number(v[12]);
  }
  function loadZxing() {
    return new Promise((res, rej) => {
      if (window.ZXing) return res(window.ZXing);
      const s = document.createElement('script'); s.src = '/zxing.js'; s.onload = () => res(window.ZXing); s.onerror = rej; document.head.appendChild(s);
    });
  }
  // 横長の枠で連続読み取り。pick は読んだ文字列を値にする(対象外は null)。f は枠(表示範囲に対する割合)
  async function startBarcodeCamera(video, onValue, hooks, opt) {
    hooks = hooks || {};
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    if (!(await attach(video, stream))) return gone(stream);
    // 焦点が合うまで連続オートフォーカスを要求(対応端末のみ)
    try { const tr = stream.getVideoTracks()[0], caps = tr.getCapabilities ? tr.getCapabilities() : {}; if (caps.focusMode && caps.focusMode.includes('continuous')) await tr.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (e) { /* 非対応 */ }
    let detector = null;
    if ('BarcodeDetector' in window) { try { const f = await BarcodeDetector.getSupportedFormats(); if (opt.formats.every((x) => f.includes(x))) detector = new BarcodeDetector({ formats: opt.formats }); } catch (e) { /* フォールバックへ */ } }
    const Z = detector ? null : await loadZxing();
    // QR は貸出画面でも使っている jsQR で読む(ZXing は1次元バーコード用)
    const qr = !detector && opt.formats.includes('qr_code') ? await loadJsQR() : null;
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
    let reader = null;
    if (Z) { reader = new Z.MultiFormatReader(); const h = new Map(); h.set(Z.DecodeHintType.POSSIBLE_FORMATS, opt.formats.filter((x) => x !== 'qr_code').map((x) => Z.BarcodeFormat[x.toUpperCase()])); h.set(Z.DecodeHintType.TRY_HARDER, true); reader.setHints(h); }
    function zxDecode(sx, sy, sw, sh) {
      const w = Math.min(1100, Math.round(sw)), hgt = Math.max(1, Math.round(sh * (w / sw)));
      canvas.width = w; canvas.height = hgt; ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, hgt);
      const d = ctx.getImageData(0, 0, w, hgt).data;
      if (qr) { const r = qr(d, w, hgt, { inversionAttempts: 'dontInvert' }); if (r && r.data) return r.data; }
      const lum = new Uint8ClampedArray(w * hgt);
      for (let i = 0, j = 0; i < d.length; i += 4, j++) lum[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      const src = new Z.RGBLuminanceSource(lum, w, hgt);
      try { return reader.decodeWithState(new Z.BinaryBitmap(new Z.HybridBinarizer(src))).getText(); } catch (e) { return null; }
    }
    let stopped = false, busy = false, last = '', lastAt = 0;
    async function tick() {
      if (stopped) return;
      if (!video.isConnected) { stopped = true; gone(stream); return; }
      if (!busy && video.videoWidth) {
        busy = true;
        try {
          // 画面に見えている範囲(object-fit:cover)を動画座標に直し、その中央の横長枠を使う
          const vw = video.videoWidth, vh = video.videoHeight, er = video.clientWidth / Math.max(1, video.clientHeight);
          let vis = { x: 0, y: 0, w: vw, h: vh };
          if (vw / vh > er) { vis.w = vh * er; vis.x = (vw - vis.w) / 2; } else { vis.h = vw / er; vis.y = (vh - vis.h) / 2; }
          const fr = { x: vis.x + vis.w * 0.05, y: vis.y + vis.h * opt.top, w: vis.w * 0.9, h: vis.h * (1 - 2 * opt.top) };
          let isbns = [];
          if (detector) {
            const found = await detector.detect(video);
            const inFrame = found.filter((f) => f.cornerPoints && f.cornerPoints.every((p) => p.x >= fr.x && p.x <= fr.x + fr.w && p.y >= fr.y && p.y <= fr.y + fr.h));
            isbns = inFrame.map((f) => opt.pick(f.rawValue)).filter(Boolean);
            if (!isbns.length && found.length && hooks.onOutside && !inFrame.length) hooks.onOutside();
          } else {
            // 全体 → 上半分 → 下半分の順(2段バーコードのISBN側を拾うため)
            for (const [dy, hh] of [[0, 1], [0, 0.55], [0.45, 0.55]]) { const t = zxDecode(fr.x, fr.y + fr.h * dy, fr.w, fr.h * hh); const v = t && opt.pick(t); if (v) { isbns = [v]; break; } }
          }
          const uniq = [...new Set(isbns)];
          if (uniq.length > 1) { if (hooks.onAmbiguous) hooks.onAmbiguous(); }
          else if (uniq.length === 1) { const now = Date.now(); if (uniq[0] !== last || now - lastAt > 2500) { last = uniq[0]; lastAt = now; onValue(uniq[0]); } else lastAt = now; }
        } catch (e) { /* フレーム単位の失敗は無視 */ }
        busy = false;
      }
      setTimeout(() => requestAnimationFrame(tick), detector ? 120 : 200);
    }
    tick();
    return { engine: detector ? 'native' : 'zxing', stop() { stopped = true; stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; } };
  }
  const startIsbnCamera = (video, onIsbn, hooks) => startBarcodeCamera(video, onIsbn, hooks, { formats: ['ean_13'], top: 0.25, pick: (s) => (bookOrMagazine(s) ? s : null) });
  // 管理しおり: QR と Code 128 のどちらでも同じ管理番号として扱う
  const itemCode = (s) => { const p = parse(s); return p.type === 'item' ? 'B' + p.code.replace(/^B/i, '').padStart(6, '0') : null; };
  const startItemCamera = (video, onCode, hooks) => startBarcodeCamera(video, onCode, hooks, { formats: ['qr_code', 'code_128'], top: 0.1, pick: itemCode });
  function bindCameraButton(btnId, wrapId, videoId, onText, hooks) {
    const btn = document.getElementById(btnId), wrap = document.getElementById(wrapId), video = document.getElementById(videoId); let cam = null;
    if (!btn) return;
    btn.addEventListener('click', async () => {
      if (cam) { cam.stop(); cam = null; wrap.hidden = true; btn.textContent = 'カメラで読み取る'; return; }
      try { wrap.hidden = false; cam = await startCamera(video, onText, hooks); btn.textContent = 'カメラを停止'; }
      catch (e) { wrap.hidden = true; alert('カメラを起動できませんでした。ブラウザのカメラ許可とHTTPS接続をご確認ください。'); }
    });
  }
  window.Scanner = { parse, attachHid, startCamera, bindCameraButton, startIsbnCamera, startItemCamera, itemCode, isbnOk, magazineOk };
})();

/* パスキー(WebAuthn)の登録・ログイン。サーバーが返すJSONオプションをブラウザ形式へ変換する */
(function () {
  const b64u = {
    dec(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); s += '==='.slice((s.length + 3) % 4); const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; },
    enc(buf) { const u = new Uint8Array(buf); let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  };
  const csrf = document.querySelector('meta[name=csrf]')?.content || '';
  const msg = document.getElementById('pkMsg');
  const say = (t, err) => { if (msg) { msg.textContent = t; msg.className = err ? 'flash err' : 'muted'; } };
  async function post(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify(body || {}) });
    return r.json();
  }
  const supported = !!(window.PublicKeyCredential && navigator.credentials);

  function creationOptions(o) {
    return { ...o, challenge: b64u.dec(o.challenge), user: { ...o.user, id: b64u.dec(o.user.id) }, excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: b64u.dec(c.id) })) };
  }
  function requestOptions(o) { return { ...o, challenge: b64u.dec(o.challenge), allowCredentials: (o.allowCredentials || []).map((c) => ({ ...c, id: b64u.dec(c.id) })) }; }
  function regJSON(c) {
    return { id: c.id, rawId: b64u.enc(c.rawId), type: c.type, authenticatorAttachment: c.authenticatorAttachment, clientExtensionResults: c.getClientExtensionResults(),
      response: { clientDataJSON: b64u.enc(c.response.clientDataJSON), attestationObject: b64u.enc(c.response.attestationObject), transports: c.response.getTransports ? c.response.getTransports() : [] } };
  }
  function authJSON(c) {
    return { id: c.id, rawId: b64u.enc(c.rawId), type: c.type, authenticatorAttachment: c.authenticatorAttachment, clientExtensionResults: c.getClientExtensionResults(),
      response: { clientDataJSON: b64u.enc(c.response.clientDataJSON), authenticatorData: b64u.enc(c.response.authenticatorData), signature: b64u.enc(c.response.signature), userHandle: c.response.userHandle ? b64u.enc(c.response.userHandle) : undefined } };
  }
  const cancelled = (e) => e && (e.name === 'NotAllowedError' || e.name === 'AbortError');

  const addBtn = document.getElementById('pkAdd');
  if (addBtn) {
    if (supported) addBtn.hidden = false; else say('このブラウザはパスキーに対応していません', true);
    addBtn.addEventListener('click', async () => {
      addBtn.disabled = true; say('');
      try {
        const opt = await post('/passkeys/register/options'); if (!opt.ok) throw new Error(opt.error);
        const cred = await navigator.credentials.create({ publicKey: creationOptions(opt.options) });
        const res = await post('/passkeys/register/verify', { challengeId: opt.challengeId, response: regJSON(cred), name: document.getElementById('pkName')?.value || '' });
        if (!res.ok) throw new Error(res.error);
        location.href = '/my-library?m=' + encodeURIComponent('パスキーを追加しました') + '#settings'; location.reload();
      } catch (e) { say(cancelled(e) ? 'キャンセルされました' : (e.message || '登録に失敗しました'), !cancelled(e)); addBtn.disabled = false; }
    });
  }

  const loginBtn = document.getElementById('pkLogin');
  if (loginBtn && supported) {
    loginBtn.hidden = false;
    loginBtn.addEventListener('click', async () => {
      loginBtn.disabled = true; say('');
      try {
        const opt = await post('/passkeys/login/options'); if (!opt.ok) throw new Error(opt.error);
        const cred = await navigator.credentials.get({ publicKey: requestOptions(opt.options) });
        const res = await post('/passkeys/login/verify', { challengeId: opt.challengeId, response: authJSON(cred), return: loginBtn.dataset.return || '/' });
        if (!res.ok) throw new Error(res.error);
        location.href = res.redirect;
      } catch (e) { say(cancelled(e) ? 'キャンセルされました' : (e.message || 'ログインに失敗しました'), !cancelled(e)); loginBtn.disabled = false; }
    });
  }
})();

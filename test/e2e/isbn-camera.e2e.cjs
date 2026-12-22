// ISBN連続登録のE2E。Chromiumの偽カメラ(バーコード画像の動画)で読み取り→一覧→登録まで確認する。
// 事前に `wrangler dev --local --port 8787` が必要。偽カメラ動画は環境変数 FAKE_CAM(.y4m)で渡す
const { chromium } = require('playwright');
const { execSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const BASE = 'http://localhost:8787', ISBN = '9784003101018';
const sql = (q) => execSync(`npx wrangler d1 execute opac --local --json --command "${q}"`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
const n = (q) => Object.values(JSON.parse(sql(q))[0].results[0])[0];
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const sid = 'isbnsid', h = createHash('sha256').update(sid).digest('hex');
  sql("DELETE FROM items WHERE manifestation_id IN (SELECT id FROM manifestations WHERE isbn13='" + ISBN + "')"); sql("DELETE FROM manifestations WHERE isbn13='" + ISBN + "'");
  sql("INSERT OR IGNORE INTO users(id,display_name,role,status,card_id) VALUES('adm2','テスト管理者','admin','active','UISBNTESTCARD')");
  sql("DELETE FROM sessions WHERE id_hash='" + h + "'");
  sql("INSERT INTO sessions(id_hash,user_id,csrf_token,expires_at) VALUES('" + h + "','adm2','csrftok2',datetime('now','+1 day'))");
  sql("INSERT INTO manifestations(id,isbn13,title,authors) VALUES('mtest1','" + ISBN + "','テスト書名','テスト著者')");
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + process.env.FAKE_CAM] });
  const ctx = await browser.newContext({ baseURL: BASE, permissions: ['camera'] });
  await ctx.addCookies([{ name: 'sid', value: sid, url: BASE }]);
  const page = await ctx.newPage(); page.on('pageerror', (e) => console.log('PAGEERR', e.message)); page.on('dialog', (d) => d.accept());
  await page.goto('/admin/catalog');
  ok(await page.isVisible('#isbnCamBtn'), '連続登録のカメラボタンが表示される');
  // 1) カメラ: 2段バーコード(ISBN + Cコード側)から ISBN だけを拾い、1冊分だけ一覧に入る
  await page.click('#isbnCamBtn');
  await page.waitForFunction(() => document.querySelectorAll('#isbnList tr.wait').length >= 1, null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(3500); // 同じバーコードが映り続けても増えないこと
  const rows = await page.$$eval('#isbnList tr.wait td:first-child', (t) => t.map((x) => x.textContent));
  ok(rows.length === 1 && rows[0].replace(/-/g, '') === ISBN, 'カメラ: ISBNを1件だけ読み取り(重複追加なし): ' + JSON.stringify(rows));
  await page.click('#isbnCamBtn'); ok(await page.isHidden('#isbnCamWrap'), 'カメラ停止で映像が隠れる');
  // 2) リーダー/手入力: 不正は拒否・10桁は13桁に変換・重複は拒否
  await page.fill('#isbnHid', '9784003101019'); await page.press('#isbnHid', 'Enter');
  ok((await page.textContent('#isbnHint')).includes('正しいISBN'), '不正なチェックディジットは拒否される');
  await page.fill('#isbnHid', '4-00-310101-4'); await page.press('#isbnHid', 'Enter'); // 同じ本のISBN-10
  ok((await page.textContent('#isbnHint')).includes('読み取り済み'), 'ISBN-10入力も13桁に正規化され重複として扱われる');
  await page.fill('#isbnHid', '978-4-10-101001-4'); await page.press('#isbnHid', 'Enter'); // 書誌なし(オフライン)→失敗する想定
  ok((await page.$$('#isbnList tr.wait')).length === 2, '手入力で2件目が追加された');
  // 3) まとめて登録: 1件目は成功(管理番号が付く)、2件目は書誌が取れず失敗のまま残る
  await page.click('#isbnGo');
  await page.waitForFunction(() => !document.getElementById('isbnGo').disabled || document.querySelectorAll('#isbnList tr.busy').length === 0, null, { timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('#isbnList tr.ok'), null, { timeout: 20000 });
  const okText = await page.textContent('#isbnList tr.ok td:nth-child(2)');
  ok(/B\d{6}/.test(okText) && okText.includes('テスト書名'), '登録成功: 管理番号と書名が表示される: ' + okText);
  ok(n("SELECT COUNT(*) FROM items WHERE manifestation_id='mtest1'") === 1, 'DBに所蔵が1件');
  await page.waitForFunction(() => document.querySelector('#isbnList tr.ng'), null, { timeout: 20000 });
  ok((await page.textContent('#isbnList tr.ng td:nth-child(2)')).includes('書誌'), '書誌が取れない行は失敗として残る');
  // 4) 再実行しても登録済みの行は二重登録されない
  await page.click('#isbnGo'); await page.waitForTimeout(1500);
  ok(n("SELECT COUNT(*) FROM items WHERE manifestation_id='mtest1'") === 1, '再実行でも二重登録されない');
  // 5) リロード後も一覧が残る
  await page.reload(); ok((await page.$$('#isbnList tr.ok')).length === 1, 'リロード後も一覧(sessionStorage)が復元される');
  // 6) CSRFなしのAPIは拒否
  const r = await page.request.post('/admin/catalog/register-one', { data: { isbn: ISBN } }); ok(r.status() === 403, 'CSRFトークンなしは403');
  // 後始末
  sql("DELETE FROM items WHERE manifestation_id='mtest1'"); sql("DELETE FROM manifestations WHERE id='mtest1'");
  await browser.close(); console.log(fails ? `\n${fails}件失敗` : '\n全て成功'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });

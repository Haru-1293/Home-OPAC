/**
 * 雑誌の定期刊行物コード(JAN): 491 + 年号1 + 雑誌コード5桁 + 月号2桁 + 年号2 + チェックデジット
 * (2025年以前の号は「年号1」が予備コード0)。横の5桁(価格)は使わない。
 */
import { cleanIsbn, isbn13CheckDigit } from './isbn';
import { uuid } from './crypto';

export interface MagazineJan { jan: string; key: string; label: string; pubDate: string }

export function parseMagazineJan(raw: string, now = new Date()): MagazineJan | null {
  let s = cleanIsbn(raw);
  if (/^491\d{15}$/.test(s)) s = s.slice(0, 13); // リーダーが価格の5桁まで続けて送る場合
  if (!/^491\d{10}$/.test(s) || isbn13CheckDigit(s.slice(0, 12)) !== Number(s[12])) return null;
  const tens = Number(s[3]), code = s.slice(4, 9), issue = Number(s.slice(9, 11)), one = Number(s[11]);
  let year = 2000 + tens * 10 + one;
  if (tens === 0) { // 旧形式は西暦の下1桁だけなので、直近の該当年とみなす
    const y = now.getUTCFullYear();
    year = y - ((y - one) % 10 + 10) % 10;
  }
  const month = issue >= 1 && issue <= 12;
  let key = code, label = month ? `${year}年${issue}月号` : `${year}年 第${issue}号`;
  const last = Number(code[4]);
  if (code[0] === '2' || code[0] === '3') { // 週刊・隔週刊: 末尾は月内の週(6〜9は増刊など)
    key = code.slice(0, 4);
    if (month) label = `${year}年${issue}月 ` + (last >= 1 && last <= 5 ? `第${last}週号` : '増刊号');
  } else if ((code[0] === '0' || code[0] === '1') && last % 2 === 0) { // 月刊の増刊: 本誌コード+1
    key = String(Number(code) - 1).padStart(5, '0');
    label += ' 増刊';
  }
  return { jan: s, key, label, pubDate: month ? `${year}-${String(issue).padStart(2, '0')}` : String(year) };
}

/** この号の書誌を用意する。誌名が未登録で name も空なら null */
export async function upsertMagazineIssue(db: D1Database, m: MagazineJan, name: string): Promise<{ id: string; title: string } | null> {
  const find = () => db.prepare('SELECT id,title FROM manifestations WHERE jan=?').bind(m.jan).first<{ id: string; title: string }>();
  const ex = await find();
  if (ex) return ex;
  const given = name.trim().slice(0, 150);
  if (given) await db.prepare('INSERT INTO magazines(code,title) VALUES(?,?) ON CONFLICT(code) DO NOTHING').bind(m.key, given).run();
  const mag = await db.prepare('SELECT title FROM magazines WHERE code=?').bind(m.key).first<{ title: string }>();
  if (!mag) return null;
  const id = uuid(), title = `${mag.title} ${m.label}`;
  try {
    await db.prepare("INSERT INTO manifestations(id,jan,title,authors,publisher,pub_date,series,source) VALUES(?,?,?,'','',?,?,'雑誌')").bind(id, m.jan, title, m.pubDate, mag.title).run();
  } catch (e) {
    const again = await find(); // 同時登録
    if (again) return again;
    throw e;
  }
  return { id, title };
}

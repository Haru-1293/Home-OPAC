import { uuid } from './crypto';
import type { BiblioData } from './books';

/** ISBNで書誌を再利用(なければ作成)。既存書誌は欠損項目のみ補完 */
export async function upsertManifestation(db: D1Database, b: BiblioData): Promise<string> {
  const ex = await db.prepare('SELECT id FROM manifestations WHERE isbn13=?').bind(b.isbn13).first<{ id: string }>();
  if (ex) {
    await db.prepare(`UPDATE manifestations SET title_kana=COALESCE(title_kana,?), subtitle=COALESCE(subtitle,?), series=COALESCE(series,?), ndc=COALESCE(ndc,?), subjects=COALESCE(subjects,?), description=COALESCE(description,?), cover_url=COALESCE(cover_url,?), authors_kana=COALESCE(authors_kana,?), price=COALESCE(price,?), updated_at=datetime('now') WHERE id=?`)
      .bind(b.titleKana ?? null, b.subtitle ?? null, b.series ?? null, b.ndc ?? null, b.subjects ?? null, b.description ?? null, b.coverUrl ?? null, b.authorsKana ?? null, b.price ?? null, ex.id).run();
    return ex.id;
  }
  const id = uuid();
  try {
    await db.prepare('INSERT INTO manifestations(id,isbn13,title,title_kana,subtitle,authors,publisher,pub_date,series,ndc,subjects,description,cover_url,source,authors_kana,price) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, b.isbn13, b.title, b.titleKana ?? null, b.subtitle ?? null, b.authors, b.publisher, b.pubDate ?? null, b.series ?? null, b.ndc ?? null, b.subjects ?? null, b.description ?? null, b.coverUrl ?? null, b.source, b.authorsKana ?? null, b.price ?? null).run();
    return id;
  } catch {
    // 並行登録で一意制約に当たった場合は既存を使う
    const again = await db.prepare('SELECT id FROM manifestations WHERE isbn13=?').bind(b.isbn13).first<{ id: string }>();
    if (again) return again.id; throw new Error('書誌の登録に失敗しました');
  }
}
export async function allocateControlNumbers(db: D1Database, count: number): Promise<number[]> {
  // 設定テーブルの採番カウンタを原子的に進める
  const r = await db.prepare("UPDATE settings SET value=CAST(CAST(value AS INTEGER)+? AS TEXT) WHERE key='next_control_number' RETURNING CAST(value AS INTEGER) v").bind(count).first<{ v: number }>();
  const end = r!.v; return Array.from({ length: count }, (_, i) => end - count + i);
}

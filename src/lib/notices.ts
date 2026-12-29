/** サイト内の通知。メールの設定や宛先の有無にかかわらず残す */
export interface Notice { kind: string; title: string; body: string; link?: string; ref?: string }
const INSERT = 'INSERT INTO notifications(user_id,kind,title,body,link,ref)';
const values = (n: Notice) => [n.kind, n.title, n.body.slice(0, 5000), n.link ?? null, n.ref ?? null];

export const noticeStmt = (db: D1Database, userId: string, n: Notice) => db.prepare(`${INSERT} VALUES(?,?,?,?,?,?)`).bind(userId, ...values(n));
/** 指定した利用者(有効な人のみ)に同じ通知を入れる */
export async function noticeUsers(db: D1Database, userIds: string[], n: Notice): Promise<void> {
  if (userIds.length) await db.prepare(`${INSERT} SELECT id,?,?,?,?,? FROM users WHERE status='active' AND id IN (SELECT value FROM json_each(?))`).bind(...values(n), JSON.stringify(userIds)).run();
}
export async function noticeAll(db: D1Database, n: Notice): Promise<void> {
  await db.prepare(`${INSERT} SELECT id,?,?,?,?,? FROM users WHERE status='active'`).bind(...values(n)).run();
}
/** 古い通知を消す(1年) */
export const pruneNotices = (db: D1Database) => db.prepare("DELETE FROM notifications WHERE created_at<datetime('now','-1 year')").run();

export type Role = 'member' | 'admin';
export interface RateLimiter { limit(o: { key: string }): Promise<{ success: boolean }> }
export interface Bindings {
  RL_AUTH?: RateLimiter; RL_SEARCH?: RateLimiter; RL_ALL?: RateLimiter;
  DB: D1Database;
  ASSETS: Fetcher;
  APP_NAME: string;
  /** 暗号化鍵(メール資格情報等)。必須 */
  SECRET_KEY: string;
  /** Google Books APIキー(任意) */
  GOOGLE_BOOKS_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  MS_CLIENT_ID?: string;
  MS_CLIENT_SECRET?: string;
  /** common / organizations / consumers / テナントID。既定 common */
  MS_TENANT?: string;
  /** 初回管理者として登録を許可する検証済みメールアドレス */
  BOOTSTRAP_ADMIN_EMAIL?: string;
  /** 公開URL(メール内リンク用)。未設定ならリクエストのoriginを使用 */
  PUBLIC_BASE_URL?: string;
}
export interface SessionUser {
  id: string; displayName: string; email: string | null; role: Role; cardId: string;
  /** 未読の通知の数 */
  unread?: number;
}
export interface Variables {
  user: SessionUser | null;
  csrf: string;
  sessionHash: string | null;
  flash: { ok?: string; err?: string };
}
export type AppEnv = { Bindings: Bindings; Variables: Variables };

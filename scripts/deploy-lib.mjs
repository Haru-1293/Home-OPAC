// Workers Builds のビルド変数(process.env)から wrangler 設定を生成する純関数群。
// ビルド変数は「ビルド時のみ」参照でき、Worker の実行時には自動注入されないため、
// デプロイ時に wrangler.toml へ [vars] として書き出し、シークレットは --secrets-file で渡す。

/** 通常の変数(平文で wrangler.toml の [vars] に入る。公開されて困らない値のみ) */
export const VARS = ['APP_NAME', 'PUBLIC_BASE_URL', 'MS_TENANT', 'GOOGLE_CLIENT_ID', 'MS_CLIENT_ID', 'BOOTSTRAP_ADMIN_EMAIL'];
/** シークレット(--secrets-file で暗号化アップロード。設定ファイルには書かない) */
export const SECRETS = ['SECRET_KEY', 'GOOGLE_CLIENT_SECRET', 'MS_CLIENT_SECRET', 'GOOGLE_BOOKS_API_KEY'];
export const DEFAULT_APP_NAME = '私の図書室';

const BAD = /[\u0000-\u001f\u007f]/;
const clean = (v) => (v === undefined || v === null || String(v).trim() === '' ? undefined : String(v).trim());

/** @returns {{vars: Record<string,string>, secrets: Record<string,string>, missingSecrets: string[]}} */
export function collect(env) {
  const vars = {}, secrets = {};
  for (const k of VARS) { const v = clean(env[k]); if (v !== undefined) vars[k] = v; }
  if (!vars.APP_NAME) vars.APP_NAME = DEFAULT_APP_NAME;
  for (const k of SECRETS) { const v = env[k] === undefined || env[k] === '' ? undefined : String(env[k]); if (v !== undefined) secrets[k] = v; }
  for (const [k, v] of Object.entries(vars)) if (BAD.test(v)) throw new Error(`ビルド変数 ${k} に制御文字が含まれています`);
  if (vars.PUBLIC_BASE_URL && !/^https:\/\/[^\s/]+(\/)?$/.test(vars.PUBLIC_BASE_URL)) throw new Error('PUBLIC_BASE_URL は https://example.com 形式(パスなし)で指定してください');
  if (vars.BOOTSTRAP_ADMIN_EMAIL && !/^[^\s@]+@[^\s@]+$/.test(vars.BOOTSTRAP_ADMIN_EMAIL)) throw new Error('BOOTSTRAP_ADMIN_EMAIL がメールアドレスの形式ではありません');
  if (vars.MS_TENANT && !/^[A-Za-z0-9.\-]+$/.test(vars.MS_TENANT)) throw new Error('MS_TENANT の形式が不正です');
  if (secrets.SECRET_KEY !== undefined && secrets.SECRET_KEY.length < 16) throw new Error('SECRET_KEY は16文字以上にしてください');
  return { vars, secrets, missingSecrets: SECRETS.filter((k) => !(k in secrets)) };
}

const tomlStr = (s) => JSON.stringify(s);

/**
 * テンプレート(wrangler.toml)の目印を置換して設定を生成する。
 *  - `# >>> BUILD VARS` 〜 `# <<< BUILD VARS` : [vars] ブロック
 *  - `# D1_DATABASE_ID`                       : database_id 行(未指定なら削除 = 自動作成に任せる)
 */
export function render(template, { vars, d1Id, d1Name, workerName }) {
  const block = ['# >>> BUILD VARS (scripts/deploy.mjs が生成)', '[vars]', ...Object.entries(vars).map(([k, v]) => `${k} = ${tomlStr(v)}`), '# <<< BUILD VARS'].join('\n');
  if (!/# >>> BUILD VARS[\s\S]*?# <<< BUILD VARS/.test(template)) throw new Error('wrangler.toml に BUILD VARS の目印がありません');
  let out = template.replace(/# >>> BUILD VARS[\s\S]*?# <<< BUILD VARS/, () => block);
  if (!/^# D1_DATABASE_ID.*$/m.test(out)) throw new Error('wrangler.toml に D1_DATABASE_ID の目印がありません');
  out = out.replace(/^# D1_DATABASE_ID.*$/m, () => (d1Id ? `database_id = ${tomlStr(d1Id)}` : '# (database_id 未指定: wrangler が D1 を自動作成・紐付けします)'));
  if (d1Name) out = out.replace(/^database_name = ".*"$/m, () => `database_name = ${tomlStr(d1Name)}`);
  if (workerName) out = out.replace(/^name = ".*"$/m, () => `name = ${tomlStr(workerName)}`);
  return out;
}

/** `wrangler d1 list --json` の出力から名前でIDを探す */
export function findDbId(listJson, name) {
  try { const arr = JSON.parse(listJson); const d = arr.find((x) => x.name === name); return d ? (d.uuid ?? d.id ?? null) : null; } catch { return null; }
}

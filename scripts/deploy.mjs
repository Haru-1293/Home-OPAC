#!/usr/bin/env node
// Workers Builds(または手元)からのデプロイ: ビルド変数 → 設定生成 → D1マイグレーション → wrangler deploy
// 使い方: node scripts/deploy.mjs [--dry-run | --preview]
//   --preview : 非本番ブランチ用。DESIGN_PREVIEW=1 を付けて `wrangler versions upload`(本番には出ない・マイグレーションなし)
//   Workers Builds の「デプロイコマンド」には `npm run deploy` を設定してください。
import { readFileSync, writeFileSync, rmSync, mkdtempSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collect, render, findDbId, SECRETS } from './deploy-lib.mjs';

const dry = process.argv.includes('--dry-run');
const preview = process.argv.includes('--preview');
const GENERATED = 'wrangler.generated.toml';
const d1Name = process.env.D1_DATABASE_NAME?.trim() || 'opac';
const workerName = process.env.WORKER_NAME?.trim() || undefined;

function wrangler(args, { capture = false } = {}) {
  const r = spawnSync('npx', ['--no-install', 'wrangler', ...args], { stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8', env: process.env });
  if (r.status !== 0 && !capture) { console.error(`\n✖ wrangler ${args[0]} が失敗しました (exit ${r.status})`); process.exit(r.status ?? 1); }
  return r;
}
function lookupDbId() {
  if (process.env.D1_DATABASE_ID?.trim()) return process.env.D1_DATABASE_ID.trim();
  if (dry) return null;
  const r = wrangler(['d1', 'list', '--json'], { capture: true });
  return r.status === 0 ? findDbId(r.stdout, d1Name) : null;
}

const { vars, secrets } = collect(process.env);
if (preview) {
  // プレビューはブランチ別URLで動くので、本番ドメイン固定の PUBLIC_BASE_URL は外す(シークレットは本番の設定済みの値が共有される)
  delete vars.PUBLIC_BASE_URL; vars.DESIGN_PREVIEW = '1';
  for (const k of Object.keys(secrets)) delete secrets[k];
}
const template = readFileSync('wrangler.toml', 'utf8');
const write = (d1Id) => writeFileSync(GENERATED, render(template, { vars, d1Id, d1Name, workerName }));

console.log('▶ 注入する変数(wrangler.toml [vars]):', Object.keys(vars).join(', '));
console.log('▶ 注入するシークレット(--secrets-file):', Object.keys(secrets).join(', ') || '(なし)');
if (!secrets.SECRET_KEY) console.warn('⚠ SECRET_KEY が未設定: Worker に設定済みの値があれば維持されます(初回デプロイなら必ずビルド変数に設定してください。変更すると保存済みのメール送信アカウントを復号できなくなります)');
const googleOk = vars.GOOGLE_CLIENT_ID && secrets.GOOGLE_CLIENT_SECRET, msOk = vars.MS_CLIENT_ID && secrets.MS_CLIENT_SECRET;
if (!googleOk && !msOk) console.warn('⚠ Google / Microsoft のOAuthクライアント(ID+シークレット)がどちらもビルド変数にありません。初回の管理者ログインにはどちらか一方が必要です(パスキーは先にログインしてから追加します)');
if (!vars.PUBLIC_BASE_URL) console.warn('⚠ PUBLIC_BASE_URL 未設定: 招待メールのURLは受信リクエストのオリジンから生成されます');

const branch = (process.env.WORKERS_CI_BRANCH || 'preview').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 40);
if (preview) {
  const id = lookupDbId();
  if (!id) { console.error('✖ プレビュー用に D1 の database_id が必要です。本番を一度デプロイするか、D1_DATABASE_ID ビルド変数を設定してください'); process.exit(1); }
  write(id);
  console.log(`▶ プレビューをアップロード(ブランチ: ${branch}, D1は本番と共有・読み取りのみ)`);
  wrangler(['versions', 'upload', '-c', GENERATED, '--tag', branch, '--message', `design preview ${branch}`]);
  console.log('✔ プレビュー完了(ダッシュボードのビルド結果にプレビューURLが出ます)');
  process.exit(0);
}
const migrate = () => wrangler(['d1', 'migrations', 'apply', 'DB', '--remote', '-c', GENERATED]);
let secretsDir;
try {
  let id = lookupDbId();
  write(id);
  if (dry) {
    wrangler(['deploy', '--dry-run', '-c', GENERATED]);
    console.log('✔ dry-run 完了(設定ファイル:', GENERATED + ')');
    process.exit(0);
  }
  const deployArgs = ['deploy', '-c', GENERATED];
  if (Object.keys(secrets).length) {
    secretsDir = mkdtempSync(join(tmpdir(), 'opac-secrets-'));
    const f = join(secretsDir, 'secrets.json');
    writeFileSync(f, JSON.stringify(secrets), { mode: 0o600 });
    deployArgs.push('--secrets-file', f);
  }
  if (id) { console.log('▶ D1 マイグレーション(デプロイ前)'); migrate(); wrangler(deployArgs); }
  else {
    console.log('▶ D1 が未作成のため、デプロイ時に自動作成します');
    wrangler(deployArgs);
    id = lookupDbId();
    if (!id && existsSync(GENERATED)) { const m = /^database_id = "([^"]+)"/m.exec(readFileSync(GENERATED, 'utf8')); id = m?.[1] ?? null; }
    if (!id) { console.error('✖ D1 の database_id を特定できませんでした。D1_DATABASE_ID ビルド変数を設定して再実行してください'); process.exit(1); }
    write(id);
    console.log('▶ D1 マイグレーション(初回デプロイ後)'); migrate();
  }
  console.log('✔ デプロイ完了');
} finally {
  if (secretsDir) rmSync(secretsDir, { recursive: true, force: true });
}
void SECRETS;

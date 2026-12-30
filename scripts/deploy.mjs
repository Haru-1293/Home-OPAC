#!/usr/bin/env node
// Workers Builds(または手元)からのデプロイ: ビルド変数 → 設定生成 → D1マイグレーション → wrangler deploy
// 使い方: node scripts/deploy.mjs [--dry-run]
//   Workers Builds の「デプロイコマンド」には `npm run deploy` を設定してください。
import { readFileSync, writeFileSync, rmSync, mkdtempSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collect, render, findDbId, SECRETS } from './deploy-lib.mjs';
import { MOVE, planMove, copyDatabase, markSql } from './move-db.mjs';

const dry = process.argv.includes('--dry-run');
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
const template = readFileSync('wrangler.toml', 'utf8');
const write = (d1Id) => writeFileSync(GENERATED, render(template, { vars, d1Id, d1Name, workerName }));

console.log('▶ 注入する変数(wrangler.toml [vars]):', Object.keys(vars).join(', '));
console.log('▶ 注入するシークレット(--secrets-file):', Object.keys(secrets).join(', ') || '(なし)');
if (!secrets.SECRET_KEY) console.warn('⚠ SECRET_KEY が未設定: Worker に設定済みの値があれば維持されます(初回デプロイなら必ずビルド変数に設定してください。変更すると保存済みのメール送信アカウントを復号できなくなります)');
const googleOk = vars.GOOGLE_CLIENT_ID && secrets.GOOGLE_CLIENT_SECRET, msOk = vars.MS_CLIENT_ID && secrets.MS_CLIENT_SECRET;
if (!googleOk && !msOk) console.warn('⚠ Google / Microsoft のOAuthクライアント(ID+シークレット)がどちらもビルド変数にありません。初回の管理者ログインにはどちらか一方が必要です(パスキーは先にログインしてから追加します)');
if (!vars.PUBLIC_BASE_URL) console.warn('⚠ PUBLIC_BASE_URL 未設定: 招待メールのURLは受信リクエストのオリジンから生成されます');

const migrate = () => wrangler(['d1', 'migrations', 'apply', 'DB', '--remote', '-c', GENERATED]);
/** D1の地域移動(scripts/move-db.mjs)。切り替え先を返す。新しくコピーしたときは mark を返す */
function moveDb(currentId, dir) {
  const list = wrangler(['d1', 'list', '--json'], { capture: true });
  // 一覧が取れないまま進むと、移行後に古いDBへ戻してしまうおそれがあるので中止する
  if (list.status !== 0) throw new Error('D1 の一覧を取得できませんでした');
  const plan = planMove(list.stdout, currentId);
  if (!plan) return { id: currentId, name: d1Name };
  const conf = { old: join(process.cwd(), 'wrangler.old.generated.toml'), new: join(process.cwd(), GENERATED) };
  if (plan.from) writeFileSync(conf.old, render(template, { vars, d1Id: plan.from, d1Name: MOVE.from, workerName }));
  writeFileSync(conf.new, render(template, { vars, d1Id: plan.to, d1Name: MOVE.to, workerName }));
  const run = (db, args, opts) => {
    const r = wrangler(['d1', ...args, '--remote', '-c', conf[db]], opts);
    if (r.status !== 0) { console.error(r.stdout); throw new Error(`D1 の操作に失敗しました(${args[0]})`); }
    return r;
  };
  const dump = join(dir, 'dump.sql');
  const result = copyDatabase({
    query: (db, sql) => JSON.parse(run(db, ['execute', 'DB', '--json', '--command', sql], { capture: true }).stdout)[0].results,
    exportOld: () => {
      if (!plan.from) throw new Error(`コピー元の ${MOVE.from} がありません`);
      run('old', ['export', 'DB', '--output', dump], { capture: true });
    },
    importNew: () => run('new', ['execute', 'DB', '--yes', '--file', dump], { capture: true }),
  });
  return { id: plan.to, name: MOVE.to, mark: result === 'copied' ? () => run('new', ['execute', 'DB', '--command', markSql], { capture: true }) : undefined };
}

let secretsDir, dumpDir;
try {
  let id = lookupDbId(), mark;
  write(id);
  if (dry) {
    wrangler(['deploy', '--dry-run', '-c', GENERATED]);
    console.log('✔ dry-run 完了(設定ファイル:', GENERATED + ')');
    process.exit(0);
  }
  {
    // ダンプには利用者の情報が入るので、本人だけが読める一時フォルダに置いて、終わったら消す
    dumpDir = mkdtempSync(join(tmpdir(), 'opac-dump-'));
    const moved = moveDb(id, dumpDir);
    id = moved.id; mark = moved.mark;
    if (id) writeFileSync(GENERATED, render(template, { vars, d1Id: id, d1Name: moved.name, workerName }));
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
  mark?.();
  console.log('✔ デプロイ完了');
} finally {
  if (secretsDir) rmSync(secretsDir, { recursive: true, force: true });
  if (dumpDir) rmSync(dumpDir, { recursive: true, force: true });
  rmSync('wrangler.old.generated.toml', { force: true });
}
void SECRETS;

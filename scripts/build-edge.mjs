#!/usr/bin/env node
/**
 * 本番 Worker（apps/edge）が配信する静的ファイル一式を apps/edge/public に作る。
 *
 * - index.html   : サンプル原本 + db-bridge.js（ステージングと同じ注入処理）
 * - raw.html     : サンプル原本（SHA-256 が原本と一致することを確認する）
 * - db-bridge.js : DBブリッジ
 * - console/     : 管理コンソール（Vite、base=/console/）
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BRIDGE_FILE, FAVICON_FILE, ROOT, injectBridge, readRawSample } from './sample-inject.mjs';

const OUT = path.join(ROOT, 'apps/edge/public');
const ORIGINAL = path.join(ROOT, 'AI Agent Management Platform オフラインサンプル V1.2.html');

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const raw = readRawSample();
if (fs.existsSync(ORIGINAL) && sha256(fs.readFileSync(ORIGINAL, 'utf8')) !== sha256(raw)) {
  throw new Error('apps/web/sample/index.html が添付の原本と一致しません');
}
fs.writeFileSync(path.join(OUT, 'raw.html'), raw);
fs.writeFileSync(path.join(OUT, 'index.html'), injectBridge(raw));
fs.copyFileSync(BRIDGE_FILE, path.join(OUT, 'db-bridge.js'));
fs.copyFileSync(FAVICON_FILE, path.join(OUT, 'favicon.svg'));

// Windows では pnpm.cmd を直接 execFileSync できないため、Web 側の Vite を Node で実行する。
const web = path.join(ROOT, 'apps/web');
execFileSync(process.execPath, [path.join(web, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', path.join(OUT, 'console'), '--emptyOutDir'], {
  cwd: web,
  stdio: 'inherit',
  env: { ...process.env, VITE_BASE: '/console/' },
});

// Pages 用の設定ファイルは Worker では使わない（配信もしない）。
fs.rmSync(path.join(OUT, 'console/_redirects'), { force: true });

console.log(`edge assets: ${OUT} (raw sha256 ${sha256(raw).slice(0, 12)}…)`);

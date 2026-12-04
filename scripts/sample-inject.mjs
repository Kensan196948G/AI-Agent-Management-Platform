/**
 * サンプル原本（apps/web/sample/index.html）に db-bridge.js を注入する共通処理。
 * ステージングの配信サーバ（sample-preview.mjs）と本番のビルド（build-edge.mjs）で同じ結果にする。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..');
export const SAMPLE_DIR = path.join(ROOT, 'apps/web/sample');
export const SAMPLE_FILE = path.join(SAMPLE_DIR, 'index.html');
export const BRIDGE_FILE = path.join(SAMPLE_DIR, 'db-bridge.js');
/** タブのアイコン（主WebUIとコンソールで共通）。 */
export const FAVICON_FILE = path.join(ROOT, 'apps/web/public/favicon.svg');

export const BRIDGE_TAG = '<script src="/db-bridge.js" defer></script>';

export function readRawSample() {
  return fs.readFileSync(SAMPLE_FILE, 'utf8');
}

export function injectBridge(rawHtml) {
  const injected = rawHtml.replace('</body>', `  ${BRIDGE_TAG}\n</body>`);
  if (injected === rawHtml) throw new Error('could not inject db-bridge.js (no </body>)');
  return injected;
}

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
  // 原本はブリッジ起動前に前回の画面を復元し、以後も画面全体を定期保存する。
  // DB版ではその区間だけを配信前に置き換え、原本用の保存領域・テーマ設定には触れない。
  const memoryOnly = rawHtml
    .replace(/var KEY='aamp-demo-v2',S;[\s\S]*?(?=\/\* ---------- audit \/ notify \/ toast ---------- \*\/)/,
      'var fresh=true,S=seed();function save(){}\n')
    .replace('try{localStorage.removeItem(KEY);}catch(e){}', '');
  if (memoryOnly === rawHtml || memoryOnly.includes('aamp-demo-v2') || /\bKEY\b/.test(memoryOnly)) {
    throw new Error('could not isolate offline sample storage');
  }
  // 原本のスコープ内で、初回描画前にDB用のカタログと受払表示を登録する。
  const boot = "if(!location.hash)location.hash='#/dash';";
  const catalog = fs.readFileSync(path.join(SAMPLE_DIR, 'db-catalog.js'), 'utf8');
  const style = fs.readFileSync(path.join(SAMPLE_DIR, 'db-catalog.css'), 'utf8');
  if (memoryOnly.split(boot).length !== 2 || !memoryOnly.includes('</head>')) {
    throw new Error('could not locate sample catalog injection points');
  }
  const dbView = memoryOnly
    .replace(boot, () => catalog + '\n' + boot)
    .replace('</head>', () => '<style>' + style + '</style></head>');
  const injected = dbView.replace('</body>', `  ${BRIDGE_TAG}\n</body>`);
  if (injected === dbView) throw new Error('could not inject db-bridge.js (no </body>)');
  return injected;
}

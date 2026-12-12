import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const baseURL = process.env.SAMPLE_BASE_URL ?? 'http://127.0.0.1:19762';
const localChrome = '/home/kensan/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome';
// 指定が無くローカルのブラウザも無い環境（CI）では、Playwrightが導入したものを使う。
const executablePath = process.env.CHROME_PATH ?? (existsSync(localChrome) ? localChrome : undefined);

/**
 * サンプルUI × DBブリッジ専用のE2E。
 * 事前に API（19760）とサンプル配信（19762）を起動しておく。
 * 公開Previewに対して実行する場合は SAMPLE_BASE_URL を指定する。
 */
export default defineConfig({
  testDir: './e2e-sample',
  outputDir: './test-results/sample',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-sample' }]],
  use: {
    baseURL,
    viewport: { width: 1440, height: 900 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    launchOptions: { executablePath, args: ['--no-sandbox'] },
  },
});

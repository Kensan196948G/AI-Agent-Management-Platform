import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:19751';
const localChrome = '/home/kensan/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome';
const executablePath = process.env.CHROME_PATH ?? (existsSync(localChrome) ? localChrome : undefined);

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results/console',
  globalSetup: './e2e/global-setup.ts',
  timeout: baseURL.startsWith('https') ? 180_000 : 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL,
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: { executablePath, args: ['--no-sandbox'] },
  },
  webServer: {
    command: 'pnpm exec vite preview --port 19751 --host 127.0.0.1',
    url: baseURL,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});

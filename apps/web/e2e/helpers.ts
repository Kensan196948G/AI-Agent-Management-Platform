import path from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';

export function uniqueName(prefix: string): string {
  return `[UI-E2E] ${prefix} ${new Date().toISOString().slice(11, 19).replaceAll(':', '')}`;
}

export async function contextFor(browser: Browser, role: string): Promise<BrowserContext> {
  return browser.newContext({
    storageState: path.resolve(process.cwd(), '.auth', `${role}.json`),
    viewport: { width: 1280, height: 900 },
  });
}

export async function open(browser: Browser, role: string, url: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await contextFor(browser, role);
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'networkidle' });
  return { context, page };
}

export async function expectHeading(page: Page, text: string): Promise<void> {
  await page.locator('.top h1', { hasText: text }).first().waitFor();
}

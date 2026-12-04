import { expect, test } from '@playwright/test';
import { contextFor } from './helpers';

test('未ログインではログイン画面に誘導され、誤PINはエラーになる', async ({ page }) => {
  await page.goto('/audit', { waitUntil: 'networkidle' });
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('radio', { name: /佐藤 基盤/ }).click();
  await page.getByLabel('PIN（4桁）').fill('9999');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('ログインIDまたはPINが違います');
});

test('ロールによってサイドバーの表示が変わる', async ({ browser }) => {
  const developerContext = await contextFor(browser, 'developer');
  const developer = await developerContext.newPage();
  await developer.goto('/', { waitUntil: 'networkidle' });
  await expect(developer.getByRole('navigation').getByText('工房')).toBeVisible();
  await expect(developer.getByRole('navigation').getByText('監査ログ')).toHaveCount(0);
  await developerContext.close();

  const userContext = await contextFor(browser, 'user');
  const user = await userContext.newPage();
  await user.goto('/', { waitUntil: 'networkidle' });
  await expect(user.getByRole('navigation').getByText('受払・承認')).toBeVisible();
  await expect(user.getByRole('navigation').getByText('工房')).toHaveCount(0);
  await expect(user.getByRole('navigation').getByText('緊急停止')).toHaveCount(0);
  await userContext.close();
});

test('カタログの空状態と条件クリア', async ({ browser }) => {
  const context = await contextFor(browser, 'user');
  const page = await context.newPage();
  await page.goto('/catalog', { waitUntil: 'networkidle' });
  await page.getByLabel('検索').fill('存在しないエージェントXYZ');
  await expect(page.getByText('公開中のエージェントがありません')).toBeVisible();
  await page.getByRole('button', { name: '条件をクリア' }).click();
  await expect(page.getByLabel('検索')).toHaveValue('');
  await expect(page.locator('.agent-card').first()).toBeVisible();
  await context.close();
});

test('工房の入力エラーが項目下に表示される', async ({ browser }) => {
  const context = await contextFor(browser, 'developer');
  const page = await context.newPage();
  await page.goto('/workshop/new', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /白紙から作成/ }).click();
  await page.getByRole('button', { name: '次へ' }).click();
  await page.getByRole('button', { name: '次へ' }).click();
  await expect(page.getByText('名前は必須です')).toBeVisible();
  await expect(page.getByText('目的は10文字以上で記入してください')).toBeVisible();
  await context.close();
});

test('カタログのDrawerはEscで閉じる', async ({ browser }) => {
  const context = await contextFor(browser, 'user');
  const page = await context.newPage();
  await page.goto('/catalog', { waitUntil: 'networkidle' });
  await page.locator('.agent-card').first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await context.close();
});

test('利用申請の期間エラーが表示される', async ({ browser }) => {
  const context = await contextFor(browser, 'user');
  const page = await context.newPage();
  await page.goto('/catalog', { waitUntil: 'networkidle' });
  await page.locator('.agent-card').first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('利用目的').fill('E2E: 期間の検証');
  await dialog.getByLabel('開始日').fill('2026-12-20');
  await dialog.getByLabel('終了日').fill('2026-12-10');
  await dialog.getByRole('button', { name: /利用申請を送信/ }).click();
  await expect(dialog.getByText('終了日は開始日以降にしてください')).toBeVisible();
  await context.close();
});

test('キーボードだけでログインからダッシュボードへ到達できる', async ({ page }) => {
  await page.goto('/login', { waitUntil: 'networkidle' });
  await page.getByRole('radio', { name: /佐藤 基盤/ }).focus();
  await page.keyboard.press('Enter');
  await page.getByLabel('PIN（4桁）').focus();
  await page.keyboard.type('1234');
  await page.getByRole('button', { name: 'ログイン', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.top h1')).toHaveText('ダッシュボード');
  await expect(page.getByText('あなたの番').first()).toBeVisible();
});

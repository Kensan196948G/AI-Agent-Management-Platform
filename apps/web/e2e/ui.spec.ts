import { expect, test } from '@playwright/test';
import { contextFor } from './helpers';

test('未ログインではログイン画面に誘導され、誤PINはエラーになる', async ({ page }) => {
  await page.goto('/audit', { waitUntil: 'networkidle' });
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('radio', { name: /佐藤 基盤/ }).click();
  await expect(page.getByLabel('PIN（4桁）')).toHaveAttribute('type', 'password');
  await page.getByLabel('PIN（4桁）').fill('9999');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('ログインIDまたはPINが違います');
});

test('利用者だけが許可された場合はロールを押さずに本人のアカウントで送信できる', async ({ page }) => {
  await page.route('**/api/auth/me', route => route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED' } } }));
  await page.route('**/api/auth/demo-users', route => route.fulfill({
    json: { demo: false, users: [{ login: 'user', role: 'user', name: 'テスト利用者', department: '検証' }] },
  }));
  let submitted = '';
  await page.route('**/api/auth/login', route => {
    submitted = route.request().postDataJSON().login;
    return route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED', message: '試験終了' } } });
  });
  await page.goto('/login');
  const option = page.getByRole('radio');
  await expect(option).toHaveCount(1);
  await expect(option).toHaveAttribute('aria-checked', 'true');
  await page.getByLabel('PIN（4桁）').fill('0000');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect.poll(() => submitted).toBe('user');
});

test('許可アカウントが空のときはログインできない', async ({ page }) => {
  await page.route('**/api/auth/me', route => route.fulfill({ status: 401, json: { error: { code: 'UNAUTHORIZED' } } }));
  await page.route('**/api/auth/demo-users', route => route.fulfill({ json: { demo: false, users: [] } }));
  await page.goto('/login');
  await expect(page.getByRole('alert')).toContainText('利用可能なアカウントがありません');
  await expect(page.getByLabel('PIN（4桁）')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'ログイン', exact: true })).toBeDisabled();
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

test('受払の読込中・403・再試行と期限切れの表示（PC最小幅）', async ({ browser }) => {
  const context = await contextFor(browser, 'user');
  const page = await context.newPage();
  await page.setViewportSize({ width: 1024, height: 768 });
  // 認証は実際のセッションを使い、時間に依存する期限切れと通信エラーは応答を固定する。
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  let denied = true;
  await page.route('**/api/leases', (route) => route.fulfill({ json: { leases: [] } }));
  await page.route('**/api/usage-requests', async (route) => {
    if (denied) {
      await waiting;
      return route.fulfill({ status: 403, json: { error: { message: '閲覧権限がありません' } } });
    }
    return route.fulfill({ json: { requests: [{
      id: 'expired', requestNo: 'REQ-EXPIRED', agentName: '期限確認用', riskLevel: 0,
      isRequester: true, requesterName: '申請者', department: '検証', purpose: '期限の確認',
      createdAt: '2025-01-01T00:00:00Z', periodStart: '2025-01-01', periodEnd: '2025-01-02',
      status: 'approved', lease: { leaseNo: 'LSE-EXPIRED', status: 'expired', expiresAt: '2025-01-02T14:59:59Z' },
    }] } });
  });
  await page.goto('/requests');
  await expect(page.getByText('受払の情報を読み込み中...')).toBeVisible();
  release();
  await expect(page.getByRole('alert')).toContainText('HTTP 403');
  denied = false;
  await page.getByRole('button', { name: '再試行' }).click();
  const active = page.getByRole('tab', { name: /貸出中/ });
  await expect(active.locator('.count')).toHaveText('0');
  await active.click();
  await expect(page.getByText('貸出中の申請はありません')).toBeVisible();
  const closed = page.getByRole('tab', { name: /終了・却下/ });
  await expect(closed.locator('.count')).toHaveText('1');
  await closed.click();
  const expired = page.getByRole('article').filter({ hasText: 'REQ-EXPIRED' });
  await expect(expired.getByText('期限切れ', { exact: true })).toBeVisible();
  await expect(expired.getByRole('button')).toHaveCount(0);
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

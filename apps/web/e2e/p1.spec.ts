import { expect, test } from '@playwright/test';
import type { AgentSummary } from '@agenthub/shared';
import { contextFor, uniqueName } from './helpers';

test('S02 前の詳細が遅れても、表示と利用申請は後から選んだ対象に一致する', async ({ browser }) => {
  const context = await contextFor(browser, 'user');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  try {
    const page = await context.newPage();
    const list = page.waitForResponse('**/api/agents?view=catalog*');
    await page.goto('/catalog');
    const { agents }: { agents: AgentSummary[] } = await (await list).json();
    expect(agents.length).toBeGreaterThanOrEqual(2);
    const [first, second] = agents;
    const delayed = '**/api/agents/' + first.id;
    await page.route(delayed, async (route) => {
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    });
    const started = page.waitForRequest(delayed);
    await page.locator('.agent-card').nth(0).click();
    await started;
    await expect(page.getByRole('dialog')).toHaveAccessibleName(first.name);
    await page.keyboard.press('Escape');
    await page.locator('.agent-card').nth(1).click();
    const drawer = page.getByRole('dialog', { name: second.name, exact: true });
    const purpose = uniqueName('申請先の照合');
    await drawer.getByLabel('利用目的').fill(purpose);
    const previous = page.waitForResponse(delayed);
    release();
    await (await previous).finished();
    // 旧応答の処理と次の描画を待ってから、表示・入力・実際の送信先を照合する。
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(drawer.getByText(second.purpose, { exact: true })).toBeVisible();
    await expect(drawer.getByLabel('利用目的')).toHaveValue(purpose);
    const sent = page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/api/usage-requests'));
    await drawer.getByRole('button', { name: '利用申請を送信' }).click();
    expect((await sent).postDataJSON().agentId).toBe(second.id);
    await page.getByRole('dialog', { name: '利用申請を受け付けました' }).getByRole('link', { name: '受払・承認へ' }).click();
    await expect(page.getByRole('article').filter({ hasText: purpose })).toContainText(second.name);
  } finally {
    release();
    await context.close();
  }
});

test('S02 詳細のIDが選択と一致しなければ利用申請を表示しない', async ({ browser }) => {
  const context = await contextFor(browser, 'user');
  try {
    const page = await context.newPage();
    await page.route('**/api/agents/*', async (route) => {
      const response = await route.fetch();
      const { agent } = await response.json();
      await route.fulfill({ response, json: { agent: { ...agent, id: 'different-id' } } });
    });
    await page.goto('/catalog');
    await page.locator('.agent-card').first().click();
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByRole('alert')).toContainText('選択したエージェントと詳細が一致しません');
    await expect(drawer.getByRole('form', { name: '利用申請' })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('S04 差し戻し後は詳細を再取得せず一覧に戻り、工房で理由を確認できる', async ({ browser }) => {
  const developer = await contextFor(browser, 'developer');
  const security = await contextFor(browser, 'security');
  try {
    const name = uniqueName('差し戻し後の遷移');
    const reason = '確認対象を検証環境に限定してください';
    const workshop = await developer.newPage();
    await workshop.goto('/workshop/new');
    await workshop.getByRole('button', { name: /システム調査/ }).click();
    const next = workshop.getByRole('button', { name: '次へ' });
    await next.click();
    await workshop.getByLabel(/^名前/).fill(name);
    await workshop.getByLabel(/^代わりの人/).fill('架空 代理');
    for (let step = 2; step < 6; step++) await next.click();
    await workshop.getByRole('button', { name: 'テストを実行' }).click();
    await next.click();
    await workshop.getByRole('button', { name: '審査に提出' }).click();
    const row = workshop.getByRole('row').filter({ hasText: name });
    await expect(row).toContainText('審査中');

    const review = await security.newPage();
    await review.goto('/review');
    const target = review.getByRole('button', { name: name + ' の審査を開く', exact: true });
    await target.click();
    await review.getByLabel('コメント').fill(reason);
    const detail = new URL(review.url()).pathname.replace('/review/', '/api/agents/');
    const extraReads: string[] = [];
    review.on('request', (req) => {
      if (req.method() === 'GET' && new URL(req.url()).pathname === detail) extraReads.push(detail);
    });
    const list = review.waitForResponse('**/api/agents?view=review*');
    await review.getByRole('button', { name: '差し戻す' }).click();
    await expect(review).toHaveURL(/\/review$/);
    await expect(review.getByText(/差し戻しました/)).toBeVisible();
    expect((await list).ok()).toBe(true);
    await expect(review.locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(target).toHaveCount(0);
    await expect(review.getByRole('alert')).toHaveCount(0);
    expect(extraReads).toEqual([]);

    await workshop.reload();
    await expect(row).toContainText('修正して再提出');
    await row.getByRole('link', { name: '編集' }).click();
    await expect(workshop.getByRole('alert')).toContainText(reason);
  } finally {
    await Promise.all([developer.close(), security.close()]);
  }
});

test('S02 前の申請の受付が遅れても新しい入力画面を閉じない', async ({ browser }) => {
  const context = await contextFor(browser, 'user');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  try {
    const page = await context.newPage();
    await page.goto('/catalog');
    const cards = page.locator('.agent-card');
    await cards.first().click();
    const field = page.getByLabel('利用目的');
    await field.fill(uniqueName('前の申請'));
    await page.route('**/api/usage-requests', async (route) => {
      await gate;
      await route.fulfill({ status: 201, json: { id: 'test', requestNo: 'REQ-LATE' } });
    });
    const started = page.waitForRequest('**/api/usage-requests');
    await page.getByRole('button', { name: '利用申請を送信' }).click();
    await started;
    await page.keyboard.press('Escape');
    await cards.nth(1).click();
    const purpose = uniqueName('次の入力');
    await field.fill(purpose);
    release();
    await expect(page.getByText(/REQ-LATE/)).toBeVisible();
    await expect(field).toHaveValue(purpose);
  } finally {
    release();
    await context.close();
  }
});

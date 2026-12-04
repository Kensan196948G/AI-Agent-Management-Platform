import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * サンプルV1.2のUI（見た目・操作）から、DBブリッジ経由でPostgreSQLが更新されることを検証する。
 * 画面のクリックはサンプル本来のUI要素（data-act / data-in）を使い、状態の初期選択だけを補助する。
 */
test.describe.configure({ mode: 'serial' });

async function openApp(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.waitForFunction(
    () => Boolean((window as unknown as { __DB?: { source?: string } }).__DB?.source === 'db'),
    undefined,
    { timeout: 30_000 },
  );
  const start = page.getByRole('button', { name: /自分で操作する/ });
  if (await start.count()) await start.click();
  await page.waitForTimeout(400);
  return errors;
}

async function switchRole(page: Page, role: string): Promise<void> {
  await page.selectOption('#role', role);
  await page.waitForTimeout(1000);
}

async function apiLogin(request: APIRequestContext): Promise<void> {
  const response = await request.post('/api/auth/login', { data: { login: 'admin', pin: '1234' } });
  expect(response.ok()).toBe(true);
}

async function findAgent(request: APIRequestContext, name: string): Promise<Record<string, unknown>> {
  await apiLogin(request);
  const list = await request.get('/api/agents?view=all');
  expect(list.ok()).toBe(true);
  const body = (await list.json()) as { agents: Array<{ id: string; name: string }> };
  const agent = body.agents.find((item) => item.name === name);
  expect(agent, `agent not found: ${name}`).toBeTruthy();
  const detail = await request.get(`/api/agents/${agent!.id}`);
  expect(detail.ok()).toBe(true);
  return (await detail.json()).agent as Record<string, unknown>;
}

test('DBのデータがサンプルUIに表示され、監査ログの検証が通る', async ({ page }) => {
  const errors = await openApp(page);
  const state = await page.evaluate(() => {
    const S = (window as unknown as { __S: Record<string, unknown> }).__S as {
      agents: Array<{ id: string; name: string; status: string }>;
      requests: Array<{ id: string; type: string; status: string }>;
      audit: unknown[];
      lendings: unknown[];
    };
    return {
      agents: S.agents,
      requestCount: S.requests.length,
      reviewCount: S.requests.filter((request) => request.type === '新規登録').length,
      lendings: S.lendings.length,
      audit: S.audit.length,
    };
  });
  expect(state.agents).toHaveLength(7);
  expect(state.agents.map((agent) => agent.id)).toContain('AGT-2026-0001');
  expect(state.reviewCount).toBeGreaterThanOrEqual(2);
  expect(state.lendings).toBe(2);
  expect(state.audit).toBeGreaterThan(0);

  await page.getByText('監査ログ').first().click();
  await page.waitForTimeout(400);
  await page.locator('[data-act="verify"]').first().click();
  await page.waitForTimeout(3200);
  const verification = await page.evaluate(
    () => (window as unknown as { __S: { ui: { verify: { ok: boolean; n: number; bad: number } } } }).__S.ui.verify,
  );
  expect(verification.ok).toBe(true);
  expect(verification.bad).toBe(0);
  expect(errors).toEqual([]);
});

test('S04 セキュリティ審査の承認がDBに反映される', async ({ page, request }) => {
  await openApp(page);
  await switchRole(page, 'sec');
  await page.getByText('審査・最終承認').first().click();
  await page.waitForTimeout(500);

  // 対象（業務サーバ設定診断）を選択
  await page.evaluate(() => {
    const S = (window as unknown as { __S: { ui: { flowSel: string | null }; requests: Array<{ id: string; title: string }> } }).__S;
    const target = S.requests.find((item) => item.title.indexOf('業務サーバ設定診断') >= 0);
    S.ui.flowSel = target ? target.id : S.requests[0]?.id ?? null;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await page.waitForTimeout(500);

  const checks = page.locator('[data-act="stChk"]');
  const checkCount = await checks.count();
  expect(checkCount).toBe(4);
  for (let index = 0; index < checkCount; index += 1) await checks.nth(index).click();
  await page.locator('[data-in="stCm"]').fill('E2E: DBブリッジ経由のセキュリティ承認');
  await page.locator('[data-act="stApprove"]').click();
  await page.waitForTimeout(2500);

  const agent = await findAgent(request, '業務サーバ設定診断');
  const reviews = agent.reviews as Array<{ stepKey: string; status: string }>;
  expect(reviews.find((review) => review.stepKey === 'security')?.status).toBe('approved');
  expect(reviews.find((review) => review.stepKey === 'business')?.status).toBe('current');
});

test('S02→S05 利用申請・承認・鍵発行がDBに反映される', async ({ page, request }) => {
  await openApp(page);
  await switchRole(page, 'user');
  await page.getByText('エージェントカタログ').first().click();
  await page.waitForTimeout(500);
  await page.getByText('社内文書QA').first().click();
  await page.waitForTimeout(500);
  const purpose = `E2E: DBブリッジ経由の利用申請 ${Date.now()}`;
  await page.locator('#u-purpose').fill(purpose);
  await page.locator('[data-act="requestUse"]').click();
  await page.waitForTimeout(2000);

  const created = await page.evaluate(() => {
    const S = (window as unknown as { __S: { requests: Array<{ id: string; type: string; purpose: string; status: string }> } }).__S;
    return S.requests.filter((item) => item.type === '利用申請' && item.purpose.indexOf('E2E: DBブリッジ経由の利用申請') === 0);
  });
  expect(created.length).toBeGreaterThan(0);
  const requestNo = created[0].id;
  expect(requestNo).toMatch(/^REQ-\d{4}-\d{4}$/);

  await switchRole(page, 'approver');
  await page.getByText('受払・承認').first().click();
  await page.waitForTimeout(600);
  const row = page.locator(`[data-act="selReq"][data-id="${requestNo}"]`).first();
  expect(await row.count()).toBeGreaterThan(0);
  await row.click();
  await page.waitForTimeout(400);
  const checks = page.locator('[data-act="chk"]');
  for (let index = 0; index < (await checks.count()); index += 1) await checks.nth(index).click();
  await page.locator('[data-act="approve"]').first().click();
  await page.waitForTimeout(2500);

  await apiLogin(request);
  const requests = await request.get('/api/usage-requests');
  const body = (await requests.json()) as {
    requests: Array<{ requestNo: string; status: string; lease: { leaseNo: string; status: string } | null }>;
  };
  const saved = body.requests.find((item) => item.requestNo === requestNo);
  expect(saved?.status).toBe('approved');
  expect(saved?.lease?.status).toBe('active');
});

test('S09 緊急停止がDBに反映される', async ({ page, request }) => {
  await openApp(page);
  await switchRole(page, 'admin');
  await page.evaluate(() => {
    const S = (window as unknown as { __S: { ui: { killSel: string; killScope: string } } }).__S;
    S.ui.killSel = 'AGT-2026-0002';
    S.ui.killScope = 'one';
  });
  await page.getByText('緊急停止').first().click();
  await page.waitForTimeout(500);
  await page.locator('#kreason').fill('E2E: DBブリッジ経由の緊急停止');
  await page.locator('[data-act="doKill"]').first().click();
  await page.waitForTimeout(2500);

  const agent = await findAgent(request, '工事日報の週次要約');
  expect(agent.status).toBe('suspended');
});

test('S03 工房の新規提出がDBに反映される', async ({ page, request }) => {
  await openApp(page);
  await switchRole(page, 'dev');
  await page.getByText('エージェント工房').first().click();
  await page.waitForTimeout(500);
  const name = `[E2E-LAB] 規程QA ${new Date().toISOString().slice(11, 19).replaceAll(':', '')}`;
  await page.evaluate((agentName) => {
    const S = (window as unknown as { __S: { ui: { wz: Record<string, unknown> } } }).__S;
    const wizard = S.ui.wz;
    Object.assign(wizard, {
      tpl: 'qa',
      step: 6,
      name: agentName,
      purpose: 'E2EでDBブリッジ経由の新規提出を検証するエージェントです',
      owner: '田中 開発',
      deputy: '佐藤 基盤',
      dept: '情報システム',
      scope: '本部内',
      model: '会社承認モデル（標準）',
      instr: 'あなたは社内規程の案内役です。登録された規程文書だけを根拠に回答し、最後に文書名と条番号を示してください。',
      rules: '・推測で回答しない\n・個人情報を出力しない',
      tools: ['規程文書検索', '部署共有フォルダ（読取）'],
      know: ['就業規則・社内規程'],
      guards: { pii: true, inj: true, cite: true, human: true, rate: true },
      test: null,
    });
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, name);
  await page.waitForTimeout(500);
  await page.locator('[data-act="runTest"]').click();
  await page.waitForTimeout(2600);
  await page.locator('[data-act="wzNext"]').click();
  await page.waitForTimeout(400);
  await page.locator('[data-act="wzSubmit"]').click();
  await page.waitForTimeout(3000);

  await apiLogin(request);
  const list = await request.get('/api/agents?view=all');
  const body = (await list.json()) as { agents: Array<{ name: string; status: string; riskLevel: number }> };
  const created = body.agents.find((agent) => agent.name === name);
  expect(created, `created agent not found: ${name}`).toBeTruthy();
  expect(created?.status).toBe('in_review');
});

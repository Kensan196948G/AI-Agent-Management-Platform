import { readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * サンプルV1.2のUI（見た目・操作）から、DBブリッジ経由でPostgreSQLが更新されることを検証する。
 * 画面のクリックはサンプル本来のUI要素（data-act / data-in）を使い、状態の初期選択だけを補助する。
 */
test.describe.configure({ mode: 'serial' });
// 鍵を含む通信や画面を成果物に残さない。
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

async function openApp(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.waitForFunction(
    () => Boolean((window as unknown as { __DB?: { source?: string } }).__DB?.source === 'db'),
    undefined,
    { timeout: 30_000 },
  );
  const start = page.getByRole('button', { name: /利用を開始する/ });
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
  // Seedは7件だが、下書きの1件はサンプル画面に出さない。
  expect(state.agents).toHaveLength(6);
  expect(state.agents.map((agent) => agent.id)).toContain('AGT-2026-0001');
  expect(state.reviewCount).toBeGreaterThanOrEqual(2);
  // Seedの貸出は2件だが、返却済みの1件は「貸出中」に含めない。
  expect(state.lendings).toBe(1);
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

// 申請・返却・緊急停止でSeedの表示内容が変わる前に、読み取りだけで照合する。
test.describe('S02 公開カタログ', () => {
  const qa = '社内文書QA';
  const report = '工事日報の週次要約';
  const inspection = '脆弱性照合レポート';
  const published = [qa, report, inspection];

  async function expectCards(page: Page, expected: string[]) {
    const cards = page.locator('#cards .acard');
    await expect(cards).toHaveCount(expected.length);
    await expect.poll(async () => (await cards.locator('.hd b').allInnerTexts()).sort())
      .toEqual([...expected].sort());
  }

  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await page.locator('#nav [data-r="catalog"]').click();
    await expectCards(page, published);
  });

  test('6ロールとも公開3件だけを掲載し、監査担当は申請できない', async ({ page }) => {
    for (const role of ['user', 'dev', 'sec', 'approver', 'audit', 'admin']) {
      const refreshed = page.waitForResponse('**/api/sample/bootstrap');
      await page.selectOption('#role', role);
      const { generatedAt } = await (await refreshed).json();
      await page.waitForFunction((time) =>
        (window as unknown as { __DB?: { generatedAt: string } }).__DB?.generatedAt === time, generatedAt);
      await expectCards(page, published);
      await page.locator('#cards .acard').filter({ hasText: qa }).click();
      const drawer = page.locator('.drawer');
      await expect(drawer).toContainText(qa);
      const apply = drawer.locator('[data-act="requestUse"]');
      if (role === 'audit') {
        await expect(drawer.locator('[data-act="requestUse"]:visible:enabled')).toHaveCount(0);
      } else {
        await expect(apply).toBeVisible();
        await expect(apply).toBeEnabled();
      }
      await drawer.locator('[data-act="closeDrawer"]').click();
    }
  });

  test('名前・ID・目的・部署・道具を検索し、レベルと分類で絞り込み、0件から復帰できる', async ({ page }) => {
    const input = page.locator('[data-in="catQ"]');
    const clear = page.getByRole('button', { name: '条件をクリア' });
    for (const [query, name] of [
      ['社内文書', qa], ['agt-2026-0002', report], ['根拠', qa], ['来週の予定', report],
      ['管理本部', qa], ['規程文書検索', qa],
    ]) {
      await input.fill(query);
      await expectCards(page, [name]);
    }
    await input.fill('該当なし999');
    await expectCards(page, []);
    await expect(page.locator('#view')).toContainText('エージェントがありません');
    await clear.click();
    await expect(input).toHaveValue('');
    await expectCards(page, published);
    for (const [level, names] of [
      ['L0', []], ['L1', [qa]], ['L2', [report, inspection]], ['L3', []], ['L4', []],
    ] as Array<[string, string[]]>) {
      await page.getByRole('button', { name: level, exact: true }).click();
      await expectCards(page, names);
    }
    await clear.click();
    await expectCards(page, published);
    for (const [category, names] of [
      ['IT', [inspection]], ['業務', [qa, report]], ['セキュリティ', []], ['すべて', published],
    ] as Array<[string, string[]]>) {
      const chip = page.locator(`[data-act="catCat"][data-v="${category}"]`);
      await chip.click();
      await expect(chip.locator('.n')).toHaveText(String(names.length));
      await expectCards(page, names);
    }
  });

  test('幅1024pxで横スクロールがなく、カードと詳細のID・道具数・登録内容が公開台帳と一致する', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const fitsPage = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    await expect.poll(fitsPage).toBe(true);
    const response = await page.request.get('/api/agents?view=catalog');
    expect(response.status()).toBe(200);
    const { agents } = await response.json();
    expect(agents).toHaveLength(3);
    const drawer = page.locator('.drawer');
    for (const agent of agents) {
      const card = page.locator('#cards .acard').filter({ hasText: agent.name });
      const fields = [agent.name, agent.agentId, agent.department, 'L' + agent.riskLevel, 'v' + agent.version];
      for (const field of [...fields, '道具 ' + agent.tools.length]) await expect(card).toContainText(field);
      await card.click();
      await expect(drawer).toBeVisible();
      const text = await drawer.innerText();
      expect(text.split(agent.agentId)).toHaveLength(2);
      for (const field of [
        ...fields, agent.purpose, agent.ownerName, agent.deputyName,
        '公開日', '利用範囲', '代わりの人', '使う道具', '参照する知識', '安全装置',
      ]) expect(text).toContain(field);
      await expect.poll(fitsPage).toBe(true);
      await drawer.locator('[data-act="closeDrawer"]').click();
    }
  });

  test('基盤管理者の詳細で実貸出の発行日時・期限を日本時間で示し、時間数を小数第1位に丸める', async ({ page }) => {
    await expect(page.locator('#role')).toHaveValue('admin');
    const response = await page.request.get('/api/sample/bootstrap');
    expect(response.status()).toBe(200);
    const { lendings } = await response.json();
    const lease = lendings.find((item: { agent: string }) => item.agent === 'AGT-2026-0001');
    expect(lease).toBeDefined();
    expect(Number.isSafeInteger(lease.at)).toBe(true);
    expect(Number.isSafeInteger(lease._expiresAt)).toBe(true);
    expect(lease._expiresAt).toBeGreaterThan(lease.at);
    const hours = Math.round((lease._expiresAt - lease.at) / 360_000) / 10;
    const jst = (ms: number) => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
    await page.locator('#cards .acard').filter({ hasText: qa }).click();
    const drawer = page.locator('.drawer');
    await expect(drawer).toContainText(jst(lease.at));
    await expect(drawer).toContainText(jst(lease._expiresAt));
    const duration = (await drawer.innerText()).match(/鍵の有効期限\s*(\d+(?:\.\d)?)時間/);
    expect(Number(duration?.[1])).toBe(hours);
  });
});

test('DB版は前の画面状態を読まず保存もせず、原本とテーマ設定を維持する', async ({ page, request }) => {
  const raw = await request.get('/raw');
  // 保存済みの旧データを削除せず、配信した原本からの読み取りを遮断する。
  for (const path of ['/raw', '/raw.html']) {
    await page.goto(path);
    await expect(page.locator('#nav [data-r="dash"]')).toHaveCount(1);
    expect(await page.evaluate(() => {
      try { localStorage.getItem('aamp-demo-v2'); return false; }
      catch (error) { return error instanceof DOMException && error.name === 'SecurityError'; }
    })).toBe(true);
  }
  expect((await raw.body()).equals(readFileSync(new URL('../sample/index.html', import.meta.url)))).toBe(true);
  await page.addInitScript(() => {
    localStorage.setItem('aamp-demo-v2', 'offline-only');
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === 'aamp-demo-v2') document.documentElement.dataset.readOffline = 'yes';
      return get.call(this, key);
    };
  });
  const errors = await openApp(page);
  await page.locator('#themeb').click();
  // 原本の保存周期（2.5秒）を越えても、DBの状態で原本用のデータを上書きしない。
  await page.waitForTimeout(2700);
  expect(await page.evaluate(() => document.documentElement.dataset.readOffline)).toBeUndefined();
  expect(await page.evaluate(() => localStorage['aamp-demo-v2'])).toBe('offline-only');
  expect(await page.evaluate(() => localStorage['aamp-theme'])).toMatch(/^(dark|light)$/);
  expect(errors).toEqual([]);
});

test('認証モードが不明な応答ではデモログインもDB参照も行わない', async ({ page }) => {
  let attempts = 0;
  const otherCalls: string[] = [];
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== '/api/auth/demo-users') {
      otherCalls.push(path);
      return route.abort();
    }
    attempts++;
    if (attempts === 1) return route.fulfill({ contentType: 'text/html', body: '<html></html>' });
    return route.fulfill({ json: attempts === 2 ? {} : { demo: 'true' } });
  });
  await page.goto('/');
  await expect(page.getByText(/認証モードを確認できません/)).toBeVisible();
  expect(attempts).toBe(3);
  expect(otherCalls).toEqual([]);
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

test.describe('S02→S05 利用申請と本人による鍵の受け取り', () => {

  async function afterRefresh(page: Page, action: () => Promise<unknown>) {
    const refreshed = page.waitForResponse('**/api/sample/bootstrap');
    await action();
    const { generatedAt } = await (await refreshed).json();
    await page.waitForFunction((at) =>
      (window as unknown as { __DB?: { generatedAt: string } }).__DB?.generatedAt === at, generatedAt);
  }

  async function asRole(page: Page, role: string) {
    if (await page.locator('#role').inputValue() !== role) {
      await afterRefresh(page, () => page.selectOption('#role', role));
    }
  }

  async function apply(page: Page, role: string, future = false) {
    await openApp(page);
    await asRole(page, role);
    await page.locator('#nav [data-r="catalog"]').click();
    await page.locator('#cards .acard').filter({ hasText: '社内文書QA' }).click();
    const purpose = `E2E: DBブリッジ経由の利用申請 ${Date.now()}`;
    await page.locator('#u-purpose').fill(purpose);
    const me = await (await page.request.get('/api/auth/me')).json();
    await expect(page.locator('#u-to')).toHaveValue(me.user.department);
    if (future) {
      const day = (offset: number) => new Date(Date.now() + 9 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
      await page.locator('#u-period').selectOption('custom');
      await page.locator('#u-start').fill(day(2));
      await page.locator('#u-end').fill(day(1));
      await page.locator('[data-act="requestUse"]').click();
      await expect(page.getByText(/開始日と終了日を確認/)).toBeVisible();
      await expect(page.locator('#u-purpose')).toHaveValue(purpose);
      await page.locator('#u-end').fill(day(3));
    } else {
      await page.locator('#u-period').selectOption({ label: '1か月（試行）' });
    }
    const created = page.waitForResponse('**/api/usage-requests');
    await afterRefresh(page, () => page.locator('[data-act="requestUse"]').click());
    const { requestNo, id } = await (await created).json();
    expect(requestNo).toMatch(/^REQ-\d{4}-\d{4}$/);
    await page.locator('#nav [data-r="lend"]').click();
    await page.locator(`[data-act="selReq"][data-id="${requestNo}"]`).click();
    return { requestNo: requestNo as string, id: id as string };
  }

  async function readRequest(page: Page, id: string) {
    const result = await page.request.get('/api/usage-requests');
    expect(result.status()).toBe(200);
    return (await result.json()).requests.find((r: { id: string }) => r.id === id);
  }

  async function checkAll(page: Page) {
    const checks = page.locator('[data-act="chk"]');
    await expect(checks).toHaveCount(4);
    for (let index = 0; index < 4; index++) await checks.nth(index).click();
  }

  async function approve(page: Page, requestNo: string, id: string) {
    await asRole(page, 'approver');
    await page.locator(`[data-act="selReq"][data-id="${requestNo}"]`).click();
    await expect(page.locator('[data-act="withdrawUsage"]')).toHaveCount(0);
    await checkAll(page);
    const decision = page.waitForResponse(`**/api/usage-requests/${id}/decision`);
    await afterRefresh(page, () => page.locator('[data-act="approve"]').click());
    const data = await (await decision).json();
    expect(data.status).toBe('approved');
    expect('plainKey' in data || 'lease' in data).toBe(false);
    expect((await readRequest(page, id)).lease).toBeNull();
    await expect(page.locator('.lease-key, [data-act="claimUsage"]')).toHaveCount(0);
  }

  test('承認時には貸出せず、本人だけが鍵を一度受け取って返却できる', async ({ page }) => {
    const { requestNo, id } = await apply(page, 'user');
    await approve(page, requestNo, id);
    const claim = page.locator(`[data-act="claimUsage"][data-id="${requestNo}"]`);
    await asRole(page, 'admin');
    await expect(claim).toHaveCount(0);
    await asRole(page, 'user');
    const issued = page.waitForResponse(`**/api/usage-requests/${id}/claim`);
    await afterRefresh(page, () => claim.click());
    expect((await issued).status()).toBe(200);
    const dialog = page.getByRole('dialog', { name: '貸出鍵を発行しました' });
    await expect(dialog).toBeVisible();
    // 鍵の平文はブラウザの外に出さず、検査結果の真偽値のみ取得。
    await expect.poll(() => page.evaluate(() => {
      const key = document.querySelector('.lease-key code')?.textContent;
      return !!key && key.startsWith('ahk_') && key.length > 12 &&
        !JSON.stringify([localStorage, sessionStorage, location.href, (window as unknown as { __S: unknown }).__S]).includes(key);
    })).toBe(true);
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await expect(page.locator('.lease-key')).toHaveCount(0);
    await expect(claim).toHaveCount(0);
    const saved = await readRequest(page, id);
    expect(saved.lease.status).toBe('active');
    expect(saved.canClaim).toBe(false);
    const loan = page.locator('tr').filter({ hasText: '社内文書QA' }).first();
    await asRole(page, 'approver');
    await page.locator('[data-act="lendTab"][data-v="l"]').click();
    await expect(loan.locator('[data-act="returnLend"]')).toBeDisabled();
    await asRole(page, 'user');
    await expect(claim).toHaveCount(0);
    await expect(loan).toContainText('鍵の有効期限');
    await expect(loan).not.toContainText('8時間・都度発行');
    const returned = page.waitForResponse(`**/api/leases/${saved.lease.id}/return`);
    await afterRefresh(page, () => loan.locator('[data-act="returnLend"]').click());
    expect((await returned).status()).toBe(200);
    expect(await readRequest(page, id)).toMatchObject({ status: 'returned', lease: { status: 'returned' } });
  });

  test('管理者でも自己決裁できず、申請者だけが承認待ちの申請を取り下げられる', async ({ page }) => {
    const { requestNo, id } = await apply(page, 'admin');
    await checkAll(page);
    await expect(page.locator('[data-act="approve"]')).toBeDisabled();
    await expect(page.locator('[data-act="reject"]')).toBeDisabled();
    await asRole(page, 'approver');
    await page.locator(`[data-act="selReq"][data-id="${requestNo}"]`).click();
    await expect(page.locator('[data-act="withdrawUsage"]')).toHaveCount(0);
    await asRole(page, 'admin');
    await page.locator(`[data-act="selReq"][data-id="${requestNo}"]`).click();
    const withdraw = page.getByRole('button', { name: '申請を取り下げる' });
    page.once('dialog', (dialog) => dialog.dismiss());
    await withdraw.click();
    expect((await readRequest(page, id)).status).toBe('pending');
    page.once('dialog', (dialog) => dialog.accept());
    await afterRefresh(page, () => withdraw.click());
    expect(await readRequest(page, id)).toMatchObject({ status: 'cancelled', lease: null });
    await expect(page.locator(`[data-act="selReq"][data-id="${requestNo}"]`)).toHaveCount(0);
    await page.locator('[data-act="lendTab"][data-v="h"]').click();
    await expect(page.locator('tr').filter({ hasText: requestNo })).toContainText('取り下げ済み');
  });

  test('開始日前の承認済み申請は本人に期間を示し、鍵を発行しない', async ({ page }) => {
    const { requestNo, id } = await apply(page, 'user', true);
    await approve(page, requestNo, id);
    await asRole(page, 'user');
    const scheduled = await readRequest(page, id);
    expect(scheduled).toMatchObject({ status: 'approved', lease: null, canClaim: false, claimState: 'scheduled' });
    const row = page.locator('.usage-claim').filter({ hasText: requestNo });
    await expect(row).toContainText('利用開始前');
    await expect(row).toContainText(scheduled.periodStart);
    await expect(row).toContainText(scheduled.periodEnd);
    await expect(row.locator('[data-act="claimUsage"]')).toHaveCount(0);
  });

  test('別タブで利用者が変わった後は、元の画面から鍵を発行しない', async ({ page }) => {
    const { requestNo, id } = await apply(page, 'user');
    await approve(page, requestNo, id);
    await asRole(page, 'user');
    const claim = page.locator(`[data-act="claimUsage"][data-id="${requestNo}"]`);
    await expect(claim).toBeEnabled();
    const other = await page.context().newPage();
    await openApp(other);
    await asRole(other, 'admin');
    await page.bringToFront();
    let claims = 0;
    page.on('request', (r) => { if (r.url().endsWith('/claim')) claims++; });
    await claim.click();
    await expect(page.getByText(/アカウントが変わりました/)).toBeVisible();
    expect(claims).toBe(0);
    await expect(page.locator('.lease-key')).toHaveCount(0);
    expect((await readRequest(other, id)).lease).toBeNull();
    await other.close();
  });
});

test('S09 全体停止の取消と停止処理中の再選択で重複送信せず、失敗時は停止完了を表示しない', async ({ page }) => {
  const errors = await openApp(page);
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/agents/*/suspend', async (route) => {
    calls++;
    await gate;
    await route.fulfill({ status: 409, json: { error: { message: '停止処理を拒否しました' } } });
  });
  await page.locator('#nav [data-r="kill"]').click();
  const stop = page.locator('[data-act="doKill"]');
  const rows = page.locator('[data-act="killSel"]').filter({ hasText: '稼働中' });
  await rows.first().click();
  await page.locator('[data-act="killScope"][data-v="all"]').click();
  await page.locator('#kreason').fill('E2E: 確認後キャンセル');
  await stop.click();
  await page.locator('#modal [data-act="closeModal"]').click();
  await expect(page.locator('#cfok')).toHaveCount(0);
  expect(calls).toBe(0);

  await page.locator('[data-act="killScope"][data-v="ver"]').click();
  await page.locator('#kreason').fill('E2E: 同じ版を停止するテスト');
  const sent = page.waitForRequest('**/api/agents/*/suspend');
  await stop.click();
  expect((await sent).postDataJSON().scope).toBe('version');
  await expect(stop).toBeDisabled();
  await rows.nth(1).click();
  await expect(stop).toBeDisabled();
  release();
  await expect(page.getByText(/停止処理を拒否しました/)).toBeVisible();
  await expect(stop).toBeEnabled();
  // 原本の模擬停止（520ms × 5段階）が後から完了扱いにしないことを確認。
  await page.waitForTimeout(3000);
  expect(calls).toBe(1);
  await expect(page.locator('#view .kres')).toHaveCount(0);
  await expect(page.locator('#toasts')).not.toContainText('停止しました');
  expect(errors).toEqual([]);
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
  const response = page.waitForResponse('**/api/agents/*/suspend');
  await page.locator('[data-act="doKill"]').first().click();
  const { result } = await (await response).json();
  await expect(page.locator('#db-stop-status')).toContainText(`対象 1体・失効した鍵 ${result.revokedLeases}件`);
  await expect(page.locator('[data-act="killSel"][data-id="AGT-2026-0002"]')).toContainText('停止中');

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

async function agentStatuses(request: APIRequestContext): Promise<Array<{ id: string; name: string; status: string; version: number }>> {
  await apiLogin(request);
  const list = await request.get('/api/agents?view=all');
  expect(list.ok()).toBe(true);
  return (await list.json()).agents;
}

test('S05 返却がDBに反映される', async ({ page, request }) => {
  await openApp(page);
  await page.getByText('受払・承認').first().click();
  await page.locator('[data-act="lendTab"][data-v="l"]').click();
  const buttons = page.locator('[data-act="returnLend"]');
  const before = await buttons.count();
  expect(before).toBeGreaterThan(0);
  await buttons.first().click();
  await expect
    .poll(async () => {
      await apiLogin(request);
      const body = await (await request.get('/api/leases')).json();
      return body.leases.filter((lease: { status: string }) => lease.status === 'active').length;
    })
    .toBe(before - 1);
});

test('S09→S05 停止中のエージェントの再開申請を承認するとDBが再開する', async ({ page, request }) => {
  await openApp(page);
  await page.getByText('緊急停止').first().click();
  page.once('dialog', d => void d.accept('原因を確認し、対策を実施しました'));
  const saved = page.waitForResponse(r => r.url().endsWith('/resume-requests') && r.request().method() === 'POST');
  await page.locator('[data-act="resumeReq"]').first().click();
  expect((await saved).ok()).toBe(true);
  await openApp(page);
  // ロールを切り替えて読み直しても、再開申請は残る。
  await switchRole(page, 'approver');
  await switchRole(page, 'admin');
  await page.getByText('受払・承認').first().click();
  await page.locator('[data-act="lendTab"][data-v="q"]').click();
  const requestId = await page.evaluate(() => {
    const S = (window as unknown as { __S: { requests: Array<{ id: string; type: string }> } }).__S;
    return S.requests.find((item) => item.type === '再開申請')?.id ?? '';
  });
  expect(requestId).not.toBe('');
  await page.locator(`[data-act="selReq"][data-id="${requestId}"]`).first().click();
  const checks = page.locator('[data-act="chk"]');
  for (let index = 0; index < (await checks.count()); index += 1) await checks.nth(index).click();
  await page.locator('[data-act="approve"]').first().click();
  await expect
    .poll(async () => (await agentStatuses(request)).find((agent) => agent.name === '工事日報の週次要約')?.status)
    .toBe('published');
});

test('S03 差し戻し後の再提出がDBに第2版として反映される', async ({ page, request }) => {
  // 記号を含む指示文を持つエージェントを、開発者としてAPIで提出しておく。
  const markup = 'あなたは社内規程の案内役です。回答には "文書名" と <条番号> を必ず示してください。';
  await request.post('/api/auth/login', { data: { login: 'developer', pin: '1234' } });
  const name = `[E2E-RE] 記号確認 ${Date.now()}`;
  const created = await request.post('/api/agents', {
    data: {
      name,
      purpose: '差し戻し後の再提出で指示文が変わらないことを確認します',
      templateKey: 'qa',
      department: '情報システム',
      ownerName: '田中 開発',
      deputyName: '佐藤 基盤',
      userScope: 'hq',
      modelKey: 'std',
      instructions: markup,
      prohibitions: '・推測で回答しない\n・個人情報を出力しない',
      tools: ['doc-search'],
      knowledge: [],
      guards: { pii: true, inj: true, cite: true, human: true, rate: true },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const createdId = (await created.json()).id as string;
  expect((await request.post(`/api/agents/${createdId}/submit`)).ok()).toBe(true);
  const target = (await agentStatuses(request)).find((agent) => agent.id === createdId);
  expect(target).toBeTruthy();
  const detail = (await (await request.get(`/api/agents/${target!.id}`)).json()).agent;
  const current = detail.reviews.find((review: { status: string }) => review.status === 'current');
  await request.post('/api/auth/login', { data: { login: current.assigneeRole, pin: '1234' } });
  const rejected = await request.post(`/api/agents/${target!.id}/reviews/${current.stepKey}/decision`, {
    data: { decision: 'rejected', comment: 'E2E: 再提出の確認のため差し戻し' },
  });
  expect(rejected.ok()).toBe(true);

  await openApp(page);
  await switchRole(page, 'dev');
  const reviewId = await page.evaluate((name) => {
    const S = (window as unknown as { __S: { requests: Array<{ id: string; title: string; type: string }> } }).__S;
    return S.requests.find((item) => item.type === '新規登録' && item.title.startsWith(name))?.id ?? '';
  }, target!.name);
  expect(reviewId).not.toBe('');
  await page.locator('#nav [data-r="lab"]').click();
  await expect(page.locator('.qi').filter({ hasText: name })).toContainText('E2E: 再提出の確認のため差し戻し');
  await page.getByText('審査・最終承認').first().click();
  await page.evaluate((id) => {
    (window as unknown as { __S: { ui: { flowSel: string } } }).__S.ui.flowSel = id;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, reviewId);
  await page.locator(`[data-act="revise"][data-id="${reviewId}"]`).first().click();
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    (window as unknown as { __S: { ui: { wz: { step: number } } } }).__S.ui.wz.step = 6;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await page.locator('[data-act="runTest"]').click();
  await page.waitForTimeout(2600);
  await page.locator('[data-act="wzNext"]').click();
  await page.locator('[data-act="wzSubmit"]').click();
  await expect
    .poll(async () => {
      const agent = (await agentStatuses(request)).find((item) => item.id === target!.id);
      return `${agent?.status}:v${agent?.version}`;
    })
    .toBe('in_review:v2');
  await apiLogin(request);
  const saved = (await (await request.get(`/api/agents/${target!.id}`)).json()).agent;
  expect(saved.instructions).toBe(markup);
  await page.locator('.wzdone [data-act="openFlow"]').click();
  await expect(page.locator('.pcard.sel')).toContainText(name);
  await expect(page.locator('#view')).toContainText('第2版');

});

test('S04 L3の試験運用を利用者が承認できる', async ({ page, request }) => {
  await openApp(page);
  await switchRole(page, 'user');
  await page.getByText('審査・最終承認').first().click();
  await page.evaluate(() => {
    const S = (window as unknown as { __S: { ui: { flowSel: string | null }; requests: Array<{ id: string; title: string; type: string }> } }).__S;
    S.ui.flowSel = S.requests.find((item) => item.type === '新規登録' && item.title.indexOf('パッケージ更新の適用') >= 0)?.id ?? null;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  const checks = page.locator('[data-act="stChk"]');
  await expect(checks).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) await checks.nth(index).click();
  await page.locator('[data-in="stCm"]').fill('E2E: 試験運用の評価');
  await page.locator('[data-act="stApprove"]').click();
  await expect
    .poll(async () => {
      const agent = (await agentStatuses(request)).find((item) => item.name.startsWith('パッケージ更新の適用'));
      const detail = (await (await request.get(`/api/agents/${agent!.id}`)).json()).agent;
      return detail.reviews.find((review: { stepKey: string }) => review.stepKey === 'trial')?.status;
    })
    .toBe('approved');
});

test('APIが拒否する短い停止理由では、画面もDBも停止しない', async ({ page, request }) => {
  await openApp(page);
  await page.getByText('緊急停止').first().click();
  await page.locator('[data-act="killSel"]').filter({ hasText: '稼働中' }).first().click();
  const before = (await agentStatuses(request)).filter((agent) => agent.status === 'suspended').length;
  await page.locator('#kreason').fill('漏洩');
  await page.locator('[data-act="doKill"]').click();
  await expect(page.getByText('停止理由は5文字以上で記入してください')).toBeVisible();
  await page.waitForTimeout(3200);
  expect((await agentStatuses(request)).filter((agent) => agent.status === 'suspended').length).toBe(before);
});

test('S09 全体停止は確認後にDBへ反映される', async ({ page, request }) => {
  await openApp(page);
  await page.getByText('緊急停止').first().click();
  await page.locator('[data-act="killSel"]').first().click();
  await page.locator('[data-act="killScope"][data-v="all"]').click();
  await page.locator('#kreason').fill('E2E: DBブリッジ経由の全体停止');
  await page.locator('[data-act="doKill"]').click();
  await page.waitForTimeout(1000);
  // 確認ダイアログで実行するまではDBを変更しない。
  expect((await agentStatuses(request)).some((agent) => agent.status === 'published')).toBe(true);
  await page.locator('#cfok').click();
  await expect(page.locator('#db-stop-status')).toContainText('停止完了（全体）');
  await expect
    .poll(async () => (await agentStatuses(request)).filter((agent) => agent.status === 'published').length)
    .toBe(0);
});

test('S10 改ざんチェックはDBの監査ログも検証する', async ({ page }) => {
  const errors = await openApp(page);
  await page.getByText('監査ログ').first().click();
  await page.locator('[data-act="verify"]').first().click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __DBVERIFY?: { valid: boolean } }).__DBVERIFY?.valid))
    .toBe(true);
  expect(errors).toEqual([]);
});

test('本番表示: デモの画面と計測していない値を出さず、全メニューがエラーにならない', async ({ page }) => {
  const errors = await openApp(page);
  await expect(page.locator('[data-tour-open]:visible')).toHaveCount(0);
  // メニューはDBとつながる7画面だけ。
  const menus = await page
    .locator('#nav .ni:visible')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-r') ?? ''));
  expect(menus).toEqual(['dash', 'catalog', 'lab', 'flow', 'lend', 'audit', 'kill']);
  for (const route of menus) {
    await page.evaluate((r) => {
      location.hash = '#/' + r;
    }, route);
    await page.waitForTimeout(400);
    expect((await page.locator('#view').innerText()).length, route).toBeGreaterThan(80);
  }
  // デモの画面へ直接移動しても、DBとつながる画面へ戻る。
  for (const [route, fallback] of [
    ['policy', '#/dash'],
    ['scan', '#/dash'],
    ['assets', '#/dash'],
    ['monitor', '#/catalog'],
  ]) {
    await page.evaluate((r) => {
      location.hash = '#/' + r;
    }, route);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(fallback);
  }
  // ダッシュボードに計測していない値を出さない。
  await page.evaluate(() => {
    location.hash = '#/dash';
  });
  await page.waitForTimeout(400);
  const dash = await page.locator('#view').innerText();
  expect(dash).not.toContain('本日の実行');
  expect(dash).not.toContain('緊急の脆弱性');
  expect(dash).not.toContain('関所を通った実行数');
  await expect(page.locator('[data-act="simAnom"]:visible, [data-act="tamper"]:visible')).toHaveCount(0);
  // 緊急停止は、DBに存在するエージェントが選ばれている。
  await page.evaluate(() => {
    location.hash = '#/kill';
  });
  const selected = await page.evaluate(() => {
    const S = (window as unknown as { __S: { ui: { killSel: string }; agents: Array<{ id: string }> } }).__S;
    return S.agents.some((agent) => agent.id === S.ui.killSel);
  });
  expect(selected).toBe(true);
  // 改ざんチェックの途中で別の画面へ移っても例外にならない。
  await page.evaluate(() => {
    location.hash = '#/audit';
  });
  await page.locator('[data-act="verify"]').click();
  await page.evaluate(() => {
    location.hash = '#/dash';
  });
  await page.waitForTimeout(3500);
  expect(errors).toEqual([]);
});

test('案内画面は本番向けの文章で、表示していない機能を紹介しない', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean((window as unknown as { __DB?: { source?: string } }).__DB?.source === 'db'));
  const check = async () => {
    const text = await page.locator('#modal .modal.wel').innerText();
    for (const word of ['脆弱性', '関所', 'ライブ', 'サンプル', 'OFFLINE', 'デモ', '体験', 'GATEWAY', '自動解説']) {
      expect(text, word).not.toContain(word);
    }
    expect(text).toContain('利用を開始する');
  };
  await check();
  await page.getByRole('button', { name: /利用を開始する/ }).click();
  await expect(page.locator('#toasts')).toContainText('左のメニューから各画面を利用できます');
  // 「はじめに」から開き直しても同じ文章になる。
  await page.locator('#helpb').click();
  await check();
  expect(errors).toEqual([]);
});

test('タブのアイコンが設定され、取得できる', async ({ page, request }) => {
  await openApp(page);
  await expect(page.locator('link[rel="icon"][href="/favicon.svg"]')).toHaveCount(1);
  const icon = await request.get('/favicon.svg');
  expect(icon.status()).toBe(200);
  expect(icon.headers()['content-type']).toContain('image/svg+xml');
  expect(await icon.text()).toContain('<svg');
});

const OUTAGE_TEXT = '現在、サーバーが停止しています。復旧すると自動で再開します。しばらくしてから再読み込みしてください。';

/** 停止からの復旧の確認を待つ間隔（既定30秒）をテスト用に短くする。原本のHTMLは変更しない。 */
async function shortenRetry(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __DB_BRIDGE_RETRY_MS: number }).__DB_BRIDGE_RETRY_MS = 1000;
  });
}

test('APIが停止中(503 UPSTREAM)は案内を出し、復旧すると案内を消して自動で再開する', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await shortenRetry(page);
  // 本番 Worker が APIに届かないときに返す応答と同じもの。
  await page.route('**/api/**', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      headers: { 'cache-control': 'no-store', 'retry-after': '60' },
      body: JSON.stringify({ error: { code: 'UPSTREAM', message: 'APIに接続できません。しばらくしてから再試行してください' } }),
    }),
  );
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const banner = page.locator('#db-bridge-outage');
  await expect(banner).toBeVisible();
  await expect(banner).toHaveText(OUTAGE_TEXT);
  await expect(banner).toHaveAttribute('role', 'alert');
  await expect(banner).toHaveAttribute('aria-live', 'assertive');
  // 起動時の再試行（約3秒）を終えても、案内は1つだけで、同じ内容のエラー表示を重ねない。
  await page.waitForTimeout(4000);
  await expect(banner).toHaveCount(1);
  await expect(page.getByText(/DB接続: サーバーに接続できません/)).toHaveCount(0);
  // サンプル原本の画面（メニュー）は表示されたまま。
  await expect(page.locator('#nav')).toBeVisible();

  await page.unroute('**/api/**');
  await expect(banner).toHaveCount(0, { timeout: 15_000 });
  await page.waitForFunction(
    () => Boolean((window as unknown as { __DB?: { source?: string } }).__DB?.source === 'db'),
    undefined,
    { timeout: 30_000 },
  );
  const agents = await page.evaluate(() => (window as unknown as { __S: { agents: unknown[] } }).__S.agents.length);
  expect(agents).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('APIに接続できない(通信失敗)ときも案内を出し、復旧すると消える', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await shortenRetry(page);
  await page.route('**/api/**', (route) => route.abort('connectionrefused'));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const banner = page.locator('#db-bridge-outage');
  await expect(banner).toBeVisible();
  await expect(banner).toHaveText(OUTAGE_TEXT);
  await page.unroute('**/api/**');
  await expect(banner).toHaveCount(0, { timeout: 15_000 });
  await page.waitForFunction(
    () => Boolean((window as unknown as { __DB?: { source?: string } }).__DB?.source === 'db'),
    undefined,
    { timeout: 30_000 },
  );
  expect(errors).toEqual([]);
});

// 初期Seedの件数確認・全体停止の後に実行。工房では試験ごとに新規の審査案件を作る。
// 受払では未決裁のL2申請を参照し、競合応答をブラウザ側で再現するため決裁は確定しない。
test.describe('主WebUIの提出・審査・受払の整合性', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  async function refreshed(page: Page, action: () => Promise<unknown>) {
    const next = page.waitForResponse('**/api/sample/bootstrap');
    await action();
    const response = await next;
    expect(response.status()).toBe(200);
    const { generatedAt, source } = await response.json();
    expect(source).toBe('db');
    // 再描画が終わるまで待つ。原本の状態や選択項目は書き換えない。
    await page.waitForFunction((at) =>
      (window as unknown as { __DB?: { generatedAt: string } }).__DB?.generatedAt === at, generatedAt);
  }

  async function switchTo(page: Page, role: 'dev' | 'user' | 'sec' | 'approver' | 'admin') {
    if (await page.locator('#role').inputValue() !== role) {
      await refreshed(page, () => page.selectOption('#role', role));
    }
  }

  const purpose = '規程や設定に関する問い合わせを根拠付きの案内で効率化する';
  const instructions = '登録された規程文書と機器の設定だけを参照し、回答には参照元を明記してください。';
  const prohibitions = '設定変更と外部への送信を禁止します。';

  async function fillWorkshop(page: Page) {
    const name = '[E2E-P1] 規程案内 ' + Date.now();
    await switchTo(page, 'dev');
    await page.locator('#nav [data-r="lab"]').click();
    const wizard = page.locator('#wzb');
    const next = wizard.locator('[data-act="wzNext"]');
    const field = (key: string) => wizard.locator(`[data-in="wz.${key}"]`);
    await wizard.locator('[data-act="wzTpl"][data-k="qa"]').click();
    await next.click();
    await field('name').fill(name);
    await field('dept').selectOption({ label: '情報システム' });
    await field('owner').fill('架空の責任者');
    await field('deputy').fill('架空の代理担当');
    await field('purpose').fill(purpose);
    await field('scope').selectOption({ label: '本部内' });
    await field('model').selectOption({ label: '会社承認モデル（高精度・長文向け）' });
    await next.click();
    await field('instr').fill(instructions);
    await field('rules').fill(prohibitions);
    await wizard.locator('[data-act="wzKnow"][data-k="安全衛生マニュアル"]').click();
    await next.click();
    await wizard.locator('[data-act="wzTool"][data-t="機器設定の読み取り"]').click();
    await expect(wizard.locator('.ch').filter({ hasText: '現在のリスクレベル' })).toContainText('L2');
    await next.click();
    await expect(wizard.locator('[data-act="wzGuard"][data-k="rate"]')).toBeDisabled();
    await expect(wizard.locator('.tl')).toContainText('セキュリティ審査');
    await next.click();
    await wizard.locator('[data-act="runTest"]').click();
    await expect(wizard.locator('tbody tr')).toHaveCount(6);
    await expect(wizard).toContainText('提出できます');
    await next.click();
    await expect(wizard.locator('.kv')).toContainText(name);
    await expect(wizard.locator('.kv')).toContainText(purpose);
    return name;
  }

  async function readAgent(page: Page, id: string) {
    const detail = await page.request.get('/api/agents/' + id);
    expect(detail.status()).toBe(200);
    return (await detail.json()).agent;
  }

  async function checkFour(page: Page, action: 'stChk' | 'chk') {
    const checks = page.locator(`#view [data-act="${action}"]`);
    await expect(checks).toHaveCount(4);
    for (let index = 0; index < 4; index++) await checks.nth(index).click();
  }

  async function submitWorkshop(page: Page, name: string) {
    const submit = page.locator('[data-act="wzSubmit"]');
    await expect(submit).toBeEnabled();
    const submitted = page.waitForResponse('**/api/agents/*/submit');
    await refreshed(page, () => submit.click());
    const response = await submitted;
    expect(response.status()).toBe(200);
    const { id } = (await response.json()).agent;
    const saved = await readAgent(page, id);
    expect(saved).toMatchObject({
      name, purpose, instructions, prohibitions, department: '情報システム', userScope: 'hq',
      templateKey: 'qa', modelKey: 'long', ownerName: '架空の責任者', deputyName: '架空の代理担当',
      status: 'in_review', version: 1, riskLevel: 2, currentStep: 'security',
      tools: ['device-config-read', 'doc-search', 'shared-folder'],
      knowledge: ['safety-manual', 'work-rules'], guards: { rate: true, inj: true, cite: true },
    });
    expect(saved.sandboxTests).toHaveLength(6);
    expect(saved.autoChecks).toHaveLength(7);
    expect(saved.autoChecks.every((check: { status: string }) => check.status === 'pass')).toBe(true);
    return id as string;
  }

  // 即時に消える誤通知も検出する。通知内容や認証・貸出情報は保存しない。
  async function expectConflict(page: Page, action: string, path: string) {
    await page.locator('#toasts').evaluate((root) => {
      new MutationObserver((changes) => {
        for (const change of changes) {
          for (const node of change.addedNodes) {
            if (/承認しました|提出しました|差し戻しました|発行しました/.test(node.textContent ?? '')) {
              root.setAttribute('data-unexpected-success', '');
            }
          }
        }
      }).observe(root, { childList: true, subtree: true });
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route(path, async (route) => {
      await gate;
      await route.fulfill({ status: 409, json: { error: { message: '試験用の更新競合' } } });
    });
    const conflict = page.waitForResponse(path);
    const button = page.locator('[data-act="' + action + '"]');
    await button.click();
    try {
      await expect(button).toBeDisabled();
      if (action === 'wzSubmit') {
        await page.locator('[data-act="wzGo"]').first().click();
        await expect(button).toBeVisible();
      }
    } finally {
      release();
    }
    expect((await conflict).status()).toBe(409);
    await expect(page.getByText(/試験用の更新競合/)).toBeVisible();
    await expect(page.locator('#toasts[data-unexpected-success]')).toHaveCount(0);
  }

  async function saveWorkshopDraft(page: Page) {
    const name = await fillWorkshop(page);
    const created = page.waitForResponse((r) => r.url().endsWith('/api/agents') && r.request().method() === 'POST');
    await refreshed(page, () => page.getByRole('button', { name: '下書きを保存' }).click());
    const { id } = await (await created).json();
    await expect(page.locator('.draft-row').filter({ hasText: name })).toContainText('編集中');
    expect(await readAgent(page, id)).toMatchObject({ name, status: 'draft' });
    return { id: id as string, name };
  }

  test('S03 本人の下書きを再開し、更新・再テスト・提出まで同じIDを使う', async ({ page }) => {
    const { id, name } = await saveWorkshopDraft(page);
    await switchTo(page, 'user');
    await expect(page.locator('.workshop-drafts, [data-act="wzSaveDraft"]')).toHaveCount(0);
    await expect(page.locator('#view')).not.toContainText(name);
    await switchTo(page, 'dev');
    const row = page.locator('.draft-row').filter({ hasText: name });
    await refreshed(page, () => row.getByRole('button', { name: '編集を再開' }).click());
    const field = page.locator('[data-in="wz.name"]');
    await expect(field).toHaveValue(name);
    await expect(page.locator('[data-in="wz.purpose"]')).toHaveValue(purpose);
    const renamed = name + ' 編集済み';
    await field.fill(renamed);
    const updated = page.waitForRequest((r) => r.url().endsWith('/api/agents/' + id) && r.method() === 'PUT');
    await refreshed(page, () => page.getByRole('button', { name: '下書きを保存' }).click());
    expect(Number.isFinite((await updated).postDataJSON().expectedUpdatedAt)).toBe(true);
    expect(await readAgent(page, id)).toMatchObject({ name: renamed, status: 'draft' });
    await expect(row).toHaveCount(1);
    const next = page.locator('#wzb [data-act="wzNext"]');
    await next.click();
    await expect(page.locator('[data-in="wz.instr"]')).toHaveValue(instructions);
    for (let step = 3; step < 6; step++) await next.click();
    await expect(page.locator('#wzb tbody tr')).toHaveCount(0);
    await page.locator('[data-act="runTest"]').click();
    await expect(page.locator('#wzb')).toContainText('提出できます');
    await next.click();
    expect(await submitWorkshop(page, renamed)).toBe(id);
    await expect(row).toHaveCount(0);
    const result = await page.request.get('/api/agents', { params: { view: 'workshop', q: name } });
    expect((await result.json()).agents).toHaveLength(1);
  });

  test('S03 別タブで更新済みの下書きを上書きせず、編集中の入力を残す', async ({ page }) => {
    const { id, name } = await saveWorkshopDraft(page);
    await page.locator('[data-act="wzGo"][data-n="2"]').click();
    const local = name + ' 未保存';
    await page.locator('[data-in="wz.name"]').fill(local);
    const other = await page.context().newPage();
    await openApp(other);
    await switchTo(other, 'dev');
    await other.locator('#nav [data-r="lab"]').click();
    await refreshed(other, () => other.locator(`[data-act="wzOpenDraft"][data-id="${id}"]`).click());
    const latest = name + ' 最新';
    await other.locator('[data-in="wz.name"]').fill(latest);
    await refreshed(other, () => other.getByRole('button', { name: '下書きを保存' }).click());
    await other.close();
    await refreshed(page, () => page.getByRole('button', { name: '下書きを保存' }).click());
    await expect(page.getByText(/下書きが別の画面で更新されました/)).toBeVisible();
    await expect(page.locator('[data-in="wz.name"]')).toHaveValue(local);
    await expect(page.locator('.draft-row').filter({ hasText: latest })).toContainText('編集を再開');
    expect(await readAgent(page, id)).toMatchObject({ name: latest, status: 'draft' });
  });

  test('S03 通常操作でL2を提出し、完了画面から同じ審査案件を開ける', async ({ page }) => {
    const name = await fillWorkshop(page);
    await switchTo(page, 'user');
    await expect(page.locator('[data-act="wzSubmit"]')).toBeDisabled();
    await switchTo(page, 'dev');
    await submitWorkshop(page, name);
    const fromList = page.locator('#view .tile[data-act="openFlow"]').filter({ hasText: name });
    const fromReceipt = page.locator('.wzdone [data-act="openFlow"]');
    await expect(fromList).toBeVisible();
    const reviewId = await fromList.getAttribute('data-id');
    expect(reviewId).toBeTruthy();
    await expect(fromReceipt).toHaveAttribute('data-id', reviewId!);
    await fromReceipt.click();
    await expect(page.locator('.pcard.sel')).toContainText(name);
    await expect(page.locator('.stepper .cur')).toContainText('セキュリティ審査');
    await expect(page.locator('[data-act="stApprove"]')).toBeDisabled();
    await expect(page.locator('[data-act="stReject"]')).toBeDisabled();
  });

  test('S03 保存競合時に完了扱いせず、入力を保持して再試行できる', async ({ page }) => {
    const name = await fillWorkshop(page);
    await expectConflict(page, 'wzSubmit', '**/api/agents');
    await expect(page.locator('.wzdone')).toHaveCount(0);
    await expect(page.locator('#wzb .kv')).toContainText(name);
    await expect(page.locator('#wzb .kv')).toContainText(purpose);
    await expect(page.locator('[data-act="wzSubmit"]')).toBeEnabled();
    const result = await page.request.get('/api/agents', { params: { view: 'workshop', q: name } });
    expect(result.status()).toBe(200);
    expect((await result.json()).agents).toHaveLength(0);
  });

  test('S03 下書き保存後の提出だけが失敗しても同じIDで再試行する', async ({ page }) => {
    const name = await fillWorkshop(page);
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/agents') && r.request().method() === 'POST');
    const path = '**/api/agents/*/submit';
    await expectConflict(page, 'wzSubmit', path);
    const { id } = await (await saved).json();
    await expect(page.locator('.wzdone')).toHaveCount(0);
    await expect(page.locator('[data-act="wzSubmit"]')).toBeEnabled();
    await page.unroute(path);
    expect(await submitWorkshop(page, name)).toBe(id);
    const result = await page.request.get('/api/agents', { params: { view: 'workshop', q: name } });
    expect((await result.json()).agents).toHaveLength(1);
  });

  test('S04 審査の競合時に承認完了と通知せず、元の段階を維持する', async ({ page }) => {
    const name = await fillWorkshop(page);
    const id = await submitWorkshop(page, name);
    await switchTo(page, 'sec');
    await page.locator('#nav [data-r="flow"]').click();
    await page.locator('[data-act="flowSel"]').filter({ hasText: name }).click();
    const approve = page.locator('[data-act="stApprove"]');
    await expect(approve).toBeDisabled();
    await checkFour(page, 'stChk');
    await expect(approve).toBeEnabled();
    await expectConflict(page, 'stApprove', `**/api/agents/${id}/reviews/security/decision`);
    await expect(page.locator('.stepper .cur')).toContainText('セキュリティ審査');
    expect((await readAgent(page, id)).currentStep).toBe('security');
  });

  const requestNo = 'REQ-2026-0002';

  async function pendingL2(page: Page) {
    const result = await page.request.get('/api/usage-requests');
    expect(result.status()).toBe(200);
    const item = (await result.json()).requests.find((r: { requestNo: string }) => r.requestNo === requestNo);
    expect(item).toMatchObject({ riskLevel: 2, status: 'pending', lease: null });
    return item.id as string;
  }

  async function openL2(page: Page) {
    const id = await pendingL2(page);
    await page.locator('#nav [data-r="lend"]').click();
    await page.locator(`[data-act="selReq"][data-id="${requestNo}"]`).click();
    await checkFour(page, 'chk');
    return id;
  }

  test('S05 L2の利用申請は承認者がチェックを終えても承認・却下できない', async ({ page }) => {
    await switchTo(page, 'approver');
    await openL2(page);
    await expect(page.locator('[data-act="approve"]')).toBeDisabled();
    await expect(page.locator('[data-act="reject"]')).toBeDisabled();
  });

  test('S05 管理者の決裁が競合したときは発行済みと表示せず承認待ちを保つ', async ({ page }) => {
    await switchTo(page, 'admin');
    const id = await openL2(page);
    await expect(page.locator('[data-act="approve"]')).toBeEnabled();
    await expectConflict(page, 'approve', `**/api/usage-requests/${id}/decision`);
    await expect(page.locator('#view .issue')).toHaveCount(0);
    await expect(page.locator(`[data-act="selReq"][data-id="${requestNo}"]`)).toContainText('審査中');
    expect(await pendingL2(page)).toBe(id);
  });
});


import { readFileSync } from 'node:fs';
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

test('S02→S05 利用申請・承認・鍵発行がDBに反映される', async ({ page, request }) => {
  await openApp(page);
  await switchRole(page, 'user');
  await page.getByText('エージェントカタログ').first().click();
  await page.waitForTimeout(500);
  await page.getByText('社内文書QA').first().click();
  await page.waitForTimeout(500);
  const purpose = `E2E: DBブリッジ経由の利用申請 ${Date.now()}`;
  await page.locator('#u-purpose').fill(purpose);
  // 固定日付の選択肢は期限が来ると過去になるため、当日起点の選択肢を使う。
  await page.locator('#u-period').selectOption({ label: '1か月（試行）' });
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
  await page.locator('[data-act="resumeReq"]').first().click();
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


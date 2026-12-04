import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  authHeaders,
  createPublishedAgent,
  createTestContext,
  login,
  resetDatabase,
  validAgent,
  type TestContext,
} from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.pool.end();
});
beforeEach(async () => {
  await resetDatabase(ctx.pool);
});

async function call(cookie: string, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
  return ctx.app.inject({ method, url, headers: authHeaders(cookie), payload });
}

async function requestUse(cookie: string, agentId: string): Promise<string> {
  const response = await call(cookie, 'POST', '/api/usage-requests', {
    agentId,
    purpose: '週次の点検に利用します',
    department: '土木本部',
    periodStart: '2030-01-01',
    periodEnd: '2030-03-31',
  });
  expect(response.statusCode).toBe(201);
  return (response.json() as { id: string }).id;
}

async function approve(cookie: string, requestId: string) {
  return call(cookie, 'POST', `/api/usage-requests/${requestId}/decision`, { decision: 'approved', comment: '' });
}

interface Bootstrap {
  agents: Array<{ name: string; status: string; spec: { instr: string } }>;
  requests: Array<{ type: string; _dbId: string }>;
  lendings: unknown[];
  audit: unknown[];
}

async function bootstrap(cookie: string): Promise<Bootstrap> {
  const response = await call(cookie, 'GET', '/api/sample/bootstrap');
  expect(response.statusCode).toBe(200);
  return response.json() as Bootstrap;
}

describe('サンプルUI向けまとめ取得の参照範囲', () => {
  it('一覧APIと同じく、他人の下書き・申請・貸出と全監査ログを返さない', async () => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    // 差し戻し状態は作成者・管理者・監査担当だけが参照できる。
    const other = await call(cookieByRole.developer, 'POST', '/api/agents', { ...validAgent, name: '差し戻された申請' });
    const otherId = (other.json() as { id: string }).id;
    await call(cookieByRole.developer, 'POST', `/api/agents/${otherId}/submit`);
    await call(cookieByRole.security, 'POST', `/api/agents/${otherId}/reviews/security/decision`, {
      decision: 'rejected',
      comment: '権限を見直してください',
    });
    await call(cookieByRole.developer, 'POST', '/api/agents', { ...validAgent, name: '未提出の下書き' });
    const user = await login(ctx.app, 'user');
    const requestId = await requestUse(user, id);
    expect((await approve(cookieByRole.admin, requestId)).statusCode).toBe(200);
    for (let index = 0; index < 10; index += 1) await login(ctx.app, 'auditor');

    const asAdmin = await bootstrap(cookieByRole.admin);
    expect(asAdmin.agents.map((agent) => agent.name)).toContain('差し戻された申請');
    expect(asAdmin.agents.map((agent) => agent.name)).not.toContain('未提出の下書き');
    expect(asAdmin.audit.length).toBeGreaterThan(12);
    expect(asAdmin.lendings).toHaveLength(1);

    const asApproverBeforeOwn = await bootstrap(cookieByRole.approver);
    expect(asApproverBeforeOwn.agents.map((agent) => agent.name)).not.toContain('差し戻された申請');
    expect(asApproverBeforeOwn.audit).toHaveLength(12);
    expect(asApproverBeforeOwn.lendings).toHaveLength(1);

    const developer = await bootstrap(cookieByRole.developer);
    expect(developer.agents.map((agent) => agent.name)).toContain('差し戻された申請');
    expect(developer.requests.filter((r) => r.type === '利用申請')).toHaveLength(0);
    expect(developer.lendings).toHaveLength(0);
    expect(developer.audit).toHaveLength(12);

    const asUser = await bootstrap(user);
    expect(asUser.requests.map((r) => r._dbId)).toContain(requestId);
    expect(asUser.lendings).toHaveLength(1);
  });

  it('返却した貸出は貸出中に含めず、停止中は画面の表記に合わせる', async () => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    const requestId = await requestUse(cookieByRole.admin, id);
    const decision = await approve(cookieByRole.admin, requestId);
    const leaseId = (decision.json() as { lease: { id: string } }).lease.id;
    await call(cookieByRole.admin, 'POST', `/api/leases/${leaseId}/return`, { reason: '利用終了' });
    await call(cookieByRole.admin, 'POST', `/api/agents/${id}/suspend`, { scope: 'agent', reason: '点検のため停止' });

    const data = await bootstrap(cookieByRole.admin);
    expect(data.lendings).toHaveLength(0);
    expect(data.agents[0].status).toBe('停止中');
  });
});

describe('停止・廃止と鍵の整合', () => {
  it('停止の確定前に走った承認は、停止後の状態を見て鍵を発行しない', async () => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    const requestId = await requestUse(cookieByRole.admin, id);
    const blocker = await ctx.pool.connect();
    let pending;
    try {
      await blocker.query('begin');
      await blocker.query(`update agents set status='suspended' where id=$1`, [id]);
      pending = approve(cookieByRole.admin, requestId);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await blocker.query('commit');
    } finally {
      blocker.release();
    }
    expect((await pending).statusCode).toBe(409);
    const leases = await ctx.pool.query(`select 1 from leases where status='active'`);
    expect(leases.rowCount).toBe(0);
  });

  it('廃止すると有効な鍵が失効する', async () => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    await approve(cookieByRole.admin, await requestUse(cookieByRole.admin, id));
    const retired = await call(cookieByRole.admin, 'POST', `/api/agents/${id}/retire`, { reason: '後継へ移行するため' });
    expect(retired.statusCode).toBe(200);
    const leases = await ctx.pool.query<{ status: string }>(`select status from leases`);
    expect(leases.rows.map((row) => row.status)).toEqual(['revoked']);
  });

  it('公開前のエージェントは停止できない', async () => {
    const developer = await login(ctx.app, 'developer');
    const created = await call(developer, 'POST', '/api/agents', validAgent);
    const { id } = created.json() as { id: string };
    const admin = await login(ctx.app, 'admin');
    const response = await call(admin, 'POST', `/api/agents/${id}/suspend`, { scope: 'agent', reason: '点検のため停止' });
    expect(response.statusCode).toBe(409);
  });
});

describe('不正な入力', () => {
  it('形式の不正なIDと日付は500ではなく400になる', async () => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    expect((await call(cookieByRole.admin, 'GET', '/api/agents/not-a-uuid')).statusCode).toBe(400);
    const response = await call(cookieByRole.admin, 'POST', '/api/usage-requests', {
      agentId: id,
      purpose: '週次の点検に利用します',
      department: '土木本部',
      periodStart: '2030-01-01',
      periodEnd: '2030-13-45',
    });
    expect(response.statusCode).toBe(400);
  });
});

describe('サンプル画面の表示と審査の整合', () => {
  it('DB由来の文字列はタグにならない形で返す', async () => {
    const developer = await login(ctx.app, 'developer');
    const created = await call(developer, 'POST', '/api/agents', {
      ...validAgent,
      name: '<img src=x onerror=alert(1)>',
      ownerName: '"><script>x</script>',
    });
    expect(created.statusCode).toBe(201);
    const { id } = created.json() as { id: string };
    expect((await call(developer, 'POST', `/api/agents/${id}/submit`)).statusCode).toBe(200);
    const response = await call(developer, 'GET', '/api/sample/bootstrap');
    expect(response.body).not.toContain('<img');
    expect(response.body).not.toContain('<script');
    expect(response.body).toContain('＜img');
  });

  it('2名承認の判断は実際のロールで返し、試験運用のチェックは3項目にする', async () => {
    const developer = await login(ctx.app, 'developer');
    const created = await call(developer, 'POST', '/api/agents', { ...validAgent, tools: ['prod-db-write'] });
    const { id } = created.json() as { id: string };
    expect((await call(developer, 'POST', `/api/agents/${id}/submit`)).statusCode).toBe(200);
    const steps: Array<[string, string]> = [
      ['security', 'security'],
      ['user', 'trial'],
      ['approver', 'business'],
      ['security', 'final'],
    ];
    for (const [who, step] of steps) {
      const cookie = await login(ctx.app, who);
      const response = await call(cookie, 'POST', `/api/agents/${id}/reviews/${step}/decision`, {
        decision: 'approved',
        comment: '確認しました',
      });
      expect(response.statusCode).toBe(200);
    }
    const admin = await login(ctx.app, 'admin');
    const data = (await call(admin, 'GET', '/api/sample/bootstrap')).json() as {
      requests: Array<{ byRole: string; flow: Array<{ k: string; checks: boolean[]; by: Array<{ role: string }> }> }>;
    };
    const review = data.requests[0];
    expect(review.byRole).toBe('dev');
    expect(review.flow.find((stage) => stage.k === 'pilot')?.checks).toHaveLength(3);
    expect(review.flow.find((stage) => stage.k === 'final')?.by.map((item) => item.role)).toEqual(['sec']);
  });

  it('利用期間の日付はタイムゾーンでずれない', async () => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    const decision = await approve(cookieByRole.admin, await requestUse(cookieByRole.admin, id));
    expect((decision.json() as { lease: { expiresAt: string } }).lease.expiresAt).toBe('2030-03-31T14:59:59.000Z');
    const list = (await call(cookieByRole.admin, 'GET', '/api/usage-requests')).json() as {
      requests: Array<{ periodStart: string; periodEnd: string }>;
    };
    expect(list.requests[0]).toMatchObject({ periodStart: '2030-01-01', periodEnd: '2030-03-31' });
  });
});

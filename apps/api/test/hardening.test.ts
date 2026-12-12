import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  authHeaders,
  createPublishedAgent,
  createTestContext,
  login,
  seedTestUsersAndMasters,
  validAgent,
  type TestContext,
} from './helpers';

let ctx: TestContext;

beforeEach(async () => {
  ctx = await createTestContext();
  await seedTestUsersAndMasters(ctx.pool);
});
afterEach(async () => {
  await ctx.app.close();
  await ctx.pool.end();
});

async function call(cookie: string, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
  return ctx.app.inject({ method, url, headers: authHeaders(cookie), payload });
}

function submitUsage(cookie: string, agentId: string) {
  return call(cookie, 'POST', '/api/usage-requests', {
    agentId,
    purpose: '週次の点検に利用します',
    department: '土木本部',
    periodStart: new Date().toISOString().slice(0, 10),
    periodEnd: new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10),
  });
}

async function requestUse(cookie: string, agentId: string): Promise<string> {
  const response = await submitUsage(cookie, agentId);
  expect(response.statusCode).toBe(201);
  return (response.json() as { id: string }).id;
}

async function approve(cookie: string, requestId: string) {
  return call(cookie, 'POST', `/api/usage-requests/${requestId}/decision`, { decision: 'approved', comment: '' });
}

async function approveAndClaim(admin: string, requester: string, requestId: string) {
  expect((await approve(admin, requestId)).statusCode).toBe(200);
  const response = await call(requester, 'POST', `/api/usage-requests/${requestId}/claim`);
  expect(response.statusCode).toBe(200);
  return (response.json() as { lease: { id: string; expiresAt: string } }).lease;
}

interface Bootstrap {
  agents: Array<{
    name: string;
    status: string;
    _dbId: string;
    _publishedAt: number | null;
    guards: Record<string, boolean>;
    spec: { instr: string; guards: Record<string, boolean> };
  }>;
  requests: Array<{ type: string; _dbId: string }>;
  lendings: Array<{ _dbId: string; _mine: boolean; at: number; _expiresAt: number }>;
  audit: unknown[];
}

async function bootstrap(cookie: string): Promise<Bootstrap> {
  const response = await call(cookie, 'GET', '/api/sample/bootstrap');
  expect(response.statusCode).toBe(200);
  return response.json() as Bootstrap;
}

describe('サンプルUI向けまとめ取得の参照範囲', () => {
  it('公開時刻と安全装置5種をDBから取得し、審査中の案件に公開日を補わない', async () => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    const developer = cookieByRole.developer;
    const draft = await call(developer, 'POST', '/api/agents', { ...validAgent, name: '公開前の案件' });
    expect(draft.statusCode).toBe(201);
    const pendingId = draft.json().id;
    expect((await call(developer, 'POST', `/api/agents/${pendingId}/submit`)).statusCode).toBe(200);
    const { agents } = await bootstrap(developer);
    const published = agents.find((agent) => agent._dbId === id)!;
    const { rows } = await ctx.pool.query<{ published_at: Date }>('select published_at from agents where id=$1', [id]);
    expect(published._publishedAt).toBe(rows[0].published_at.getTime());
    expect(agents.find((agent) => agent._dbId === pendingId)?._publishedAt).toBeNull();
    expect(published.guards).toEqual(validAgent.guards);
    expect(published.spec.guards).toEqual(validAgent.guards);
  });

  it('貸出の発行・期限をミリ秒で返し、同じ対象でも利用者には自分の貸出だけを返す', async () => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    const user = await login(ctx.app, 'user');
    const admin = cookieByRole.admin;
    const ownRequest = await requestUse(user, id);
    await approveAndClaim(admin, user, ownRequest);
    await approveAndClaim(admin, cookieByRole.approver, await requestUse(cookieByRole.approver, id));
    const { rows } = await ctx.pool.query<{ id: string; issued_at: Date; expires_at: Date }>(
      'select id, issued_at, expires_at from leases where request_id=$1', [ownRequest],
    );
    const { lendings } = await bootstrap(user);
    expect(lendings).toHaveLength(1);
    expect(lendings[0]).toMatchObject({
      _dbId: rows[0].id, _mine: true, at: rows[0].issued_at.getTime(), _expiresAt: rows[0].expires_at.getTime(),
    });
    expect(lendings[0]._expiresAt).toBeGreaterThan(lendings[0].at);
    const all = (await bootstrap(admin)).lendings;
    expect(all).toHaveLength(2);
    expect(all.find((lease) => lease._dbId === rows[0].id)?._mine).toBe(false);
    expect((await bootstrap(cookieByRole.developer)).lendings).toHaveLength(0);
  });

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
    await approveAndClaim(cookieByRole.admin, user, requestId);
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
    const user = await login(ctx.app, 'user');
    const { id: leaseId } = await approveAndClaim(cookieByRole.admin, user, await requestUse(user, id));
    await call(cookieByRole.admin, 'POST', `/api/leases/${leaseId}/return`, { reason: '利用終了' });
    await call(cookieByRole.admin, 'POST', `/api/agents/${id}/suspend`, { scope: 'agent', reason: '点検のため停止' });

    const data = await bootstrap(cookieByRole.admin);
    expect(data.lendings).toHaveLength(0);
    expect(data.agents[0].status).toBe('停止中');
  });
});

describe('停止・廃止と鍵の整合', () => {
  it.each(['suspended', 'retired'])('%s への変更が先行したら、申請・監査を追加しない', async (status) => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    const blocker = await ctx.pool.connect();
    let pending;
    try {
      await blocker.query('begin');
      await blocker.query('update agents set status=$1 where id=$2', [status, id]);
      pending = submitUsage(cookieByRole.admin, id);
      // 固定時間の待機で済ませず、実際にこの接続のロック待ちになってから確定する。
      await expect.poll(async () => {
        const waiting = await blocker.query(
          `select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`,
        );
        return waiting.rowCount;
      }, { timeout: 3000 }).toBeGreaterThan(0);
      await blocker.query('commit');
    } catch (error) {
      await blocker.query('rollback');
      await pending;
      throw error;
    } finally {
      blocker.release();
    }
    expect((await pending).statusCode).toBe(409);
    expect((await ctx.pool.query('select 1 from usage_requests')).rowCount).toBe(0);
    expect((await ctx.pool.query(`select 1 from audit_logs where action='request.created'`)).rowCount).toBe(0);
  });

  it('下書きを起点とした全体停止では、他の公開中のエージェントと鍵を変更しない', async () => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    const admin = cookieByRole.admin;
    const user = await login(ctx.app, 'user');
    await approveAndClaim(admin, user, await requestUse(user, id));
    const draft = await call(cookieByRole.developer, 'POST', '/api/agents', { ...validAgent, name: '停止対象外の下書き' });
    expect(draft.statusCode).toBe(201);
    const response = await call(admin, 'POST', `/api/agents/${draft.json().id}/suspend`, { scope: 'all', reason: '点検のため停止' });
    expect(response.statusCode).toBe(409);
    expect((await ctx.pool.query('select status from agents where id=$1', [id])).rows[0].status).toBe('published');
    expect((await ctx.pool.query('select status from leases')).rows).toEqual([{ status: 'active' }]);
    expect((await ctx.pool.query(`select 1 from audit_logs where action='agent.suspended'`)).rowCount).toBe(0);
  });

  it('停止の確定前に走った承認は、停止後の状態を見て承認しない', async () => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    const requestId = await requestUse(await login(ctx.app, 'user'), id);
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
    expect((await ctx.pool.query('select status from usage_requests where id=$1', [requestId])).rows[0].status).toBe('pending');
    const leases = await ctx.pool.query(`select 1 from leases where status='active'`);
    expect(leases.rowCount).toBe(0);
  });

  it('廃止すると有効な鍵が失効する', async () => {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    const user = await login(ctx.app, 'user');
    await approveAndClaim(cookieByRole.admin, user, await requestUse(user, id));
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

describe('貸出の期限切れ', () => {
  async function expiredLease() {
    const { id, cookieByRole } = await createPublishedAgent(ctx.app);
    const admin = cookieByRole.admin;
    const user = await login(ctx.app, 'user');
    const requestId = await requestUse(user, id);
    const { id: leaseId } = await approveAndClaim(admin, user, requestId);
    await ctx.pool.query(`update leases set expires_at=now() - interval '1 second' where id=$1`, [leaseId]);
    return { id, admin, user, leaseId };
  }

  it('貸出一覧を開く前から、申請者・承認履歴と期限切れ表示、有効件数が整合する', async () => {
    const { id, admin, user } = await expiredLease();
    const detail = await call(user, 'GET', `/api/agents/${id}`);
    expect(detail.json().agent.usage.activeLeases).toBe(0);
    for (const cookie of [user, admin]) {
      const list = await call(cookie, 'GET', '/api/usage-requests');
      expect(list.json().requests).toMatchObject([
        { status: 'approved', isRequester: cookie === user, lease: { status: 'expired' } },
      ]);
    }
    const dashboard = await call(admin, 'GET', '/api/dashboard');
    expect(dashboard.json().dashboard.counts.activeLeases).toBe(0);
    expect((await bootstrap(user)).lendings).toHaveLength(0);
    const leases = await call(admin, 'GET', '/api/leases');
    expect(leases.json().leases).toMatchObject([{ status: 'expired' }]);
  });

  it.each(['return', 'revoke'])('期限切れ後に直接 %s しても承認履歴を変更しない', async (action) => {
    const { admin, user, leaseId } = await expiredLease();
    const result = await call(action === 'return' ? user : admin, 'POST', `/api/leases/${leaseId}/${action}`, { reason: '利用終了' });
    expect(result.statusCode).toBe(409);
    expect((await ctx.pool.query('select status, revoked_at from leases')).rows).toEqual([{ status: 'expired', revoked_at: null }]);
    expect((await ctx.pool.query('select status, returned_at from usage_requests')).rows).toEqual([{ status: 'approved', returned_at: null }]);
    expect((await ctx.pool.query(`select 1 from audit_logs where action in ('lease.returned','lease.revoked')`)).rowCount).toBe(0);
  });

  it.each(['suspend', 'retire'])('%s の失効件数には期限内の鍵だけを含める', async (action) => {
    const { id, admin, user } = await expiredLease();
    await approveAndClaim(admin, user, await requestUse(user, id));
    const body = action === 'suspend' ? { scope: 'agent', reason: '点検のため停止' } : { reason: '後継へ移行するため' };
    const result = await call(admin, 'POST', `/api/agents/${id}/${action}`, body);
    expect(result.statusCode).toBe(200);
    if (action === 'suspend') expect(result.json().result.revokedLeases).toBe(1);
    const keys = await ctx.pool.query('select status, revoked_at is not null as revoked from leases order by status');
    expect(keys.rows).toEqual([{ status: 'expired', revoked: false }, { status: 'revoked', revoked: true }]);
    const audit = await ctx.pool.query(`select detail from audit_logs where action in ('agent.suspended','agent.retired')`);
    expect(audit.rows).toEqual([{ detail: expect.objectContaining({ revokedLeases: 1 }) }]);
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
    const user = await login(ctx.app, 'user');
    const periodStart = new Date().toISOString().slice(0, 10);
    const periodEnd = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
    const request = await call(user, 'POST', '/api/usage-requests', {
      agentId: id, purpose: '週次の点検に利用します', department: '土木本部', periodStart, periodEnd,
    });
    expect(request.statusCode).toBe(201);
    const lease = await approveAndClaim(cookieByRole.admin, user, request.json().id);
    expect(lease.expiresAt).toBe(`${periodEnd}T15:00:00.000Z`);
    const list = (await call(cookieByRole.admin, 'GET', '/api/usage-requests')).json() as {
      requests: Array<{ periodStart: string; periodEnd: string }>;
    };
    expect(list.requests[0]).toMatchObject({ periodStart, periodEnd });
  });
});

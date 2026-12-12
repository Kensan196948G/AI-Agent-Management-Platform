import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UsageRequestView } from '@agenthub/shared';
import { verifyAuditChain } from '../src/audit';
import { withIdentity } from '../src/identity';
import { sha256 } from '../src/security';
import { authHeaders, createPublishedAgent, createTestContext, login, seedTestUsersAndMasters, type TestContext } from './helpers';

let ctx: TestContext;
let user: string;
let admin: string;
let agentId: string;

beforeEach(async () => {
  ctx = await createTestContext();
  await seedTestUsersAndMasters(ctx.pool);
  const published = await createPublishedAgent(ctx.app);
  agentId = published.id;
  admin = published.cookieByRole.admin;
  user = await login(ctx.app, 'user');
});

afterEach(async () => {
  try {
    expect((await verifyAuditChain(ctx.pool)).valid).toBe(true);
  } finally {
    await ctx.app.close();
    await ctx.pool.end();
  }
});

function post(cookie: string, url: string, payload: Record<string, unknown> = {}) {
  return ctx.app.inject({ method: 'POST', url, headers: authHeaders(cookie), payload });
}

function jstDay(offset: number) {
  return new Date(Date.now() + (9 + offset * 24) * 3_600_000).toISOString().slice(0, 10);
}

function submit(cookie: string, start: number, end: number) {
  return post(cookie, '/api/usage-requests', {
    agentId, purpose: '点検作業に使用します', department: '検証部門',
    periodStart: jstDay(start), periodEnd: jstDay(end),
  });
}

async function pending(cookie = user, start = 0, end = 1): Promise<string> {
  const response = await submit(cookie, start, end);
  expect(response.statusCode).toBe(201);
  return response.json().id;
}

function decide(id: string, decision = 'approved') {
  return post(admin, `/api/usage-requests/${id}/decision`, { decision, comment: '検証済み' });
}

function claim(id: string, cookie = user) {
  return post(cookie, `/api/usage-requests/${id}/claim`);
}

function withdraw(id: string, cookie = user) {
  return post(cookie, `/api/usage-requests/${id}/withdraw`);
}

async function view(id: string, cookie = user) {
  const response = await ctx.app.inject({ method: 'GET', url: '/api/usage-requests', headers: authHeaders(cookie) });
  expect(response.statusCode).toBe(200);
  return (response.json().requests as UsageRequestView[]).find((row) => row.id === id);
}

async function events(id: string) {
  const result = await ctx.pool.query('select action from audit_logs where target_id=$1 order by seq', [id]);
  return result.rows.map((row) => row.action);
}

// 個人認証そのものは別途検証する。ここでは検証後に渡る仮名化した本人情報を切り替える。
function asPerson<T>(person: string, task: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    withIdentity({ subject: sha256(person), roles: ['user', 'admin'] }, () => { task().then(resolve, reject); });
  });
}

describe('申請者の取り下げと決裁の分離', () => {
  it('申請者が別ロールへ切り替えても自己決裁を拒否し、別人の管理者は承認できる', async () => {
    const id = await asPerson('本人', async () => {
      const requestId = await pending(await login(ctx.app, 'user'));
      const ownAdmin = await login(ctx.app, 'admin');
      expect(await view(requestId, ownAdmin)).toMatchObject({ isSelfDecision: true, isRequester: false });
      for (const decision of ['approved', 'rejected']) {
        expect((await post(ownAdmin, `/api/usage-requests/${requestId}/decision`, { decision })).statusCode).toBe(403);
      }
      return requestId;
    });
    await asPerson('別の決裁者', async () => {
      const other = await login(ctx.app, 'admin');
      expect((await post(other, `/api/usage-requests/${id}/decision`, { decision: 'approved' })).statusCode).toBe(200);
    });
    expect(await events(id)).toEqual(['request.created', 'request.approved']);
  });

  it('同じ利用者アカウントでも別人には他人の申請・貸出・件数を見せず操作も拒否する', async () => {
    const owner = await asPerson('本人', () => login(ctx.app, 'user'));
    const other = await asPerson('別人', () => login(ctx.app, 'user'));
    const id = await asPerson('本人', () => pending(owner));
    const undecided = await asPerson('本人', () => pending(owner));
    expect((await decide(id)).statusCode).toBe(200);
    await asPerson('別人', async () => {
      expect(await view(id, other)).toBeUndefined();
      expect((await withdraw(undecided, other)).statusCode).toBe(403);
      expect((await claim(id, other)).statusCode).toBe(403);
    });
    const leaseId = await asPerson('本人', async () => {
      expect((await view(id, owner))?.canClaim).toBe(true);
      const response = await claim(id, owner);
      expect(response.statusCode).toBe(200);
      return response.json().lease.id;
    });
    await asPerson('別人', async () => {
      const get = (url: string) => ctx.app.inject({ method: 'GET', url, headers: authHeaders(other) });
      const dashboard = (await get('/api/dashboard')).json().dashboard;
      expect(dashboard.counts).toMatchObject({ pendingRequests: 0, activeLeases: 0 });
      expect(dashboard.alerts.some((alert: { kind: string }) => alert.kind === 'lease_expiring')).toBe(false);
      expect((await get('/api/leases')).json().leases.length).toBe(0);
      const sample = (await get('/api/sample/bootstrap')).json();
      expect(sample.lendings.length).toBe(0);
      expect(sample.requests.some((r: { _kind: string }) => r._kind === 'usage')).toBe(false);
      expect((await post(other, `/api/leases/${leaseId}/return`)).statusCode).toBe(403);
    });
  });

  it('管理者自身の申請は承認も却下もできず、本人が取り下げられる', async () => {
    const id = await pending(admin);
    expect((await decide(id)).statusCode).toBe(403);
    expect((await decide(id, 'rejected')).statusCode).toBe(403);
    expect(await view(id, admin)).toMatchObject({ isRequester: true, isSelfDecision: true, status: 'pending' });
    expect((await withdraw(id, admin)).statusCode).toBe(200);
    expect(await events(id)).toEqual(['request.created', 'request.withdrawn']);
  });

  it('本人以外の取り下げ、取消後の決裁・再取り下げ・鍵受取を拒否する', async () => {
    const id = await pending();
    expect((await withdraw(id, admin)).statusCode).toBe(403);
    expect((await claim(id)).statusCode).toBe(409);
    const result = await withdraw(id);
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ requestId: id, status: 'cancelled' });
    expect((await withdraw(id)).statusCode).toBe(409);
    expect((await decide(id)).statusCode).toBe(409);
    expect((await claim(id)).statusCode).toBe(409);
    expect(await view(id)).toMatchObject({ cancellationReason: 'withdrawn', canClaim: false, claimState: null, lease: null });
    expect(await events(id)).toEqual(['request.created', 'request.withdrawn']);
  });

  it('同時に承認・却下・取り下げが来ても履歴は一度だけ確定し、鍵は発行しない', async () => {
    const id = await pending();
    const responses = await Promise.all([decide(id), decide(id, 'rejected'), withdraw(id)]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409, 409]);
    const index = responses.findIndex((response) => response.statusCode === 200);
    const status = ['approved', 'rejected', 'cancelled'][index];
    expect(await view(id)).toMatchObject({ status, lease: null });
    expect(await events(id)).toEqual(['request.created', ['request.approved', 'request.rejected', 'request.withdrawn'][index]]);
  });

  it('却下時は鍵を返さず、本人も受取・取り下げできない', async () => {
    const id = await pending();
    const result = await decide(id, 'rejected');
    expect(result.statusCode).toBe(200);
    expect(Object.keys(result.json()).sort()).toEqual(['requestId', 'status']);
    expect((await claim(id)).statusCode).toBe(409);
    expect((await withdraw(id)).statusCode).toBe(409);
    expect(await events(id)).toEqual(['request.created', 'request.rejected']);
  });
});

describe('本人による一回限りの貸出鍵の受取', () => {
  it('承認後、本人だけが同時受取でも1件だけ発行し、失効後も再発行しない', async () => {
    const id = await pending();
    expect((await decide(id)).statusCode).toBe(200);
    expect(await view(id)).toMatchObject({ isRequester: true, claimState: 'ready', canClaim: true, lease: null });
    expect(await view(id, admin)).toMatchObject({ isRequester: false, canClaim: false, lease: null });
    expect((await claim(id, admin)).statusCode).toBe(403);
    expect((await withdraw(id)).statusCode).toBe(409);
    const results = await Promise.all([claim(id), claim(id)]);
    expect(results.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    expect(results.filter((response) => Boolean(response.json().plainKey)).length).toBe(1);
    const success = results.find((response) => response.statusCode === 200)!;
    expect(success.headers['cache-control']).toBe('no-store');
    const { lease, plainKey } = success.json();
    const stored = await ctx.pool.query('select id, key_hash from leases where request_id=$1', [id]);
    expect(stored.rows.map((row) => row.id)).toEqual([lease.id]);
    expect(stored.rows[0].key_hash === sha256(plainKey)).toBe(true);
    const audit = await ctx.pool.query('select detail from audit_logs where target_id=$1', [id]);
    expect(JSON.stringify(audit.rows).includes(plainKey)).toBe(false);
    expect(JSON.stringify(await view(id)).includes(plainKey)).toBe(false);
    expect((await post(admin, `/api/leases/${lease.id}/revoke`, { reason: '運用上の失効' })).statusCode).toBe(200);
    expect(await view(id)).toMatchObject({ claimState: 'issued', canClaim: false, lease: { status: 'revoked' } });
    expect((await claim(id)).statusCode).toBe(409);
    expect(await events(id)).toEqual(['request.created', 'request.approved', 'lease.issued']);
  });

  it('過去の終了日と逆転期間は申請拒否。未来の期間は承認できるが受取できない', async () => {
    expect((await submit(user, -2, -1)).statusCode).toBe(400);
    expect((await submit(user, 3, 2)).statusCode).toBe(400);
    const id = await pending(user, 1, 2);
    expect((await decide(id)).statusCode).toBe(200);
    expect(await view(id)).toMatchObject({ claimState: 'scheduled', canClaim: false });
    expect((await claim(id)).statusCode).toBe(409);
    expect((await ctx.pool.query('select id from leases')).rowCount).toBe(0);
  });

  it('開始日と終了日が日本時間の今日なら受取可能で、翌日0時から無効になる', async () => {
    const id = await pending(user, 0, 0);
    expect((await decide(id)).statusCode).toBe(200);
    const result = await claim(id);
    expect(result.statusCode).toBe(200);
    expect(result.json().lease.expiresAt).toBe(`${jstDay(0)}T15:00:00.000Z`);
  });

  it('申請後の期間経過は承認時にも受取時にも検査する', async () => {
    const awaitingApproval = await pending();
    const awaitingClaim = await pending();
    expect((await decide(awaitingClaim)).statusCode).toBe(200);
    await ctx.pool.query('update usage_requests set period_start=$1, period_end=$2 where id=any($3::uuid[])',
      [jstDay(-2), jstDay(-1), [awaitingApproval, awaitingClaim]]);
    expect((await decide(awaitingApproval)).statusCode).toBe(400);
    expect((await claim(awaitingClaim)).statusCode).toBe(409);
    expect(await view(awaitingClaim)).toMatchObject({ claimState: 'expired', canClaim: false, lease: null });
    expect(await events(awaitingApproval)).toEqual(['request.created']);
    expect(await events(awaitingClaim)).toEqual(['request.created', 'request.approved']);
  });

  it.each(['suspend', 'retire'])('%s 時に未受取分を取り消し、停止後の再開でも復活させない', async (action) => {
    const id = await pending();
    expect((await decide(id)).statusCode).toBe(200);
    const body = { scope: 'agent', reason: '運用見直しのため' };
    expect((await post(admin, `/api/agents/${agentId}/${action}`, body)).statusCode).toBe(200);
    expect((await claim(id)).statusCode).toBe(409);
    if (action === 'suspend') {
      const reopen = await post(admin, `/api/agents/${agentId}/resume-requests`, body);
      expect((await post(admin, `/api/resume-requests/${reopen.json().id}/decision`, { decision:'approved' })).statusCode).toBe(200);
      expect((await claim(id)).statusCode).toBe(409);
    }
    expect(await view(id)).toMatchObject({ status: 'cancelled', cancellationReason: 'stopped', canClaim: false, lease: null });
    const audit = await ctx.pool.query(`select detail from audit_logs where action in ('agent.suspended','agent.retired')`);
    expect(audit.rows[0].detail.cancelledRequests).toBe(1);
  });

  it('停止と受取が競合した場合は未受取取消または発行直後の失効となる', async () => {
    const id = await pending();
    expect((await decide(id)).statusCode).toBe(200);
    const [stop, receive] = await Promise.all([
      post(admin, `/api/agents/${agentId}/suspend`, { scope: 'agent', reason: '利用状況見直し' }),
      claim(id),
    ]);
    expect(stop.statusCode).toBe(200);
    expect([200, 409]).toContain(receive.statusCode);
    expect(await view(id)).toMatchObject(receive.statusCode === 200
      ? { status: 'approved', canClaim: false, lease: { status: 'revoked' } }
      : { status: 'cancelled', canClaim: false, lease: null });
    expect((await ctx.pool.query(`select id from leases where status='active'`)).rowCount).toBe(0);
  });
});

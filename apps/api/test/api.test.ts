import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../src/db';
import { authHeaders, createPublishedAgent, createTestContext, login, seedTestUsersAndMasters, validAgent } from './helpers';

let app: FastifyInstance;
let pool: DbPool;

beforeEach(async () => {
  const context = await createTestContext();
  app = context.app;
  pool = context.pool;
  await seedTestUsersAndMasters(pool);
});

afterEach(async () => {
  await app.close();
  await pool.end();
});

describe('認証', () => {
  it('未ログインではAPIを利用できない', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/dashboard' });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('UNAUTHORIZED');
  });

  it('正しいPINでログインできる', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login: 'admin', pin: '1234' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().user.role).toBe('admin');
    expect(response.headers['set-cookie']).toBeTruthy();
  });

  it('誤ったPINではログインできない', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login: 'admin', pin: '9999' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('失敗したログインは監査ログに残る（PINは残さない）', async () => {
    const failed = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login: 'admin', pin: '9999' },
    });
    expect(failed.statusCode).toBe(401);
    const auditor = await login(app, 'auditor');
    const logs = await app.inject({ method: 'GET', url: '/api/audit-logs', headers: authHeaders(auditor) });
    const entry = logs.json().logs.find((l: { action: string }) => l.action === 'auth.login_failed');
    expect(entry).toBeTruthy();
    expect(JSON.stringify(entry)).not.toContain('9999');
  });

  it('許可されていないOriginからの状態変更を拒否する（CSRF対策）', async () => {
    const developer = await login(app, 'developer');
    const denied = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: { ...authHeaders(developer), origin: 'https://evil.example' },
      payload: validAgent,
    });
    expect(denied.statusCode).toBe(403);

    const allowed = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: { ...authHeaders(developer), origin: 'http://127.0.0.1:19751' },
      payload: validAgent,
    });
    expect(allowed.statusCode).toBe(201);
  });

  it('セキュリティヘッダーを返す', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('ログイン候補にはPINを含めない', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/auth/demo-users' });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('1234');
    expect(response.json().users.length).toBe(6);
  });
});

describe('エージェント作成と提出', () => {
  it('開発者だけが作成できる', async () => {
    const developer = await login(app, 'developer');
    const created = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: authHeaders(developer),
      payload: validAgent,
    });
    expect(created.statusCode).toBe(201);

    const user = await login(app, 'user');
    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: authHeaders(user),
      payload: { ...validAgent, name: '別のエージェント' },
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it('入力を検証する', async () => {
    const developer = await login(app, 'developer');
    const response = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: authHeaders(developer),
      payload: { ...validAgent, purpose: '短い' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('秘密情報を含む指示は自動チェックで差し戻される', async () => {
    const developer = await login(app, 'developer');
    const created = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: authHeaders(developer),
      payload: { ...validAgent, instructions: 'password: himitsu を使って接続し、設定を読み取って報告してください。' },
    });
    const { id } = created.json() as { id: string };
    const submitted = await app.inject({ method: 'POST', url: `/api/agents/${id}/submit`, headers: authHeaders(developer) });
    expect(submitted.statusCode).toBe(400);
    const body = submitted.json();
    expect(body.error.details.autoChecks.find((c: { key: string }) => c.key === 'no_secrets').status).toBe('fail');
    const detail = await app.inject({ method: 'GET', url: `/api/agents/${id}`, headers: authHeaders(developer) });
    expect(detail.json().agent.status).toBe('draft');
  });

  it('提出するとL2の承認ルートが確定する', async () => {
    const developer = await login(app, 'developer');
    const created = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: authHeaders(developer),
      payload: validAgent,
    });
    const { id } = created.json() as { id: string };
    const submitted = await app.inject({ method: 'POST', url: `/api/agents/${id}/submit`, headers: authHeaders(developer) });
    expect(submitted.statusCode).toBe(200);
    const result = submitted.json().result;
    expect(result.riskLevel).toBe(2);
    expect(result.route.map((s: { key: string }) => s.key)).toEqual([
      'auto_check',
      'security',
      'business',
      'final',
      'publish',
    ]);
    const detail = submitted.json().agent;
    expect(detail.status).toBe('in_review');
    expect(detail.reviews.find((r: { stepKey: string }) => r.stepKey === 'security').status).toBe('current');
    expect(detail.sandboxTests.length).toBe(6);
    expect(detail.autoChecks.length).toBe(7);
    expect(detail.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('審査と公開', () => {
  it('段階審査を通すと公開されAgent IDが発行される', async () => {
    const { id } = await createPublishedAgent(app);
    const admin = await login(app, 'admin');
    const detail = await app.inject({ method: 'GET', url: `/api/agents/${id}`, headers: authHeaders(admin) });
    const agent = detail.json().agent;
    expect(agent.status).toBe('published');
    expect(agent.agentId).toMatch(/^AGT-\d{4}-\d{4}$/);
    expect(agent.reviews.every((r: { status: string }) => r.status === 'approved')).toBe(true);

    const verification = await app.inject({ method: 'GET', url: '/api/audit-logs/verify', headers: authHeaders(admin) });
    expect(verification.statusCode).toBe(200);
    expect(verification.json().verification.valid).toBe(true);
  });

  it('自分が提出した申請は審査できない（職務分離）', async () => {
    const developer = await login(app, 'developer');
    const created = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: authHeaders(developer),
      payload: validAgent,
    });
    const { id } = created.json() as { id: string };
    await app.inject({ method: 'POST', url: `/api/agents/${id}/submit`, headers: authHeaders(developer) });

    // 管理者は作成者ではないので職務分離には該当しないが、ロール違いは拒否される。
    const approver = await login(app, 'approver');
    const wrongRole = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/security/decision`,
      headers: authHeaders(approver),
      payload: { decision: 'approved', comment: '' },
    });
    expect(wrongRole.statusCode).toBe(403);

    // 開発者が自分の申請を審査しようとしても作成者一致で拒否。
    const own = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/security/decision`,
      headers: authHeaders(developer),
      payload: { decision: 'approved', comment: '' },
    });
    expect([403, 409]).toContain(own.statusCode);
  });

  it('差し戻し後は修正して第2版として再提出できる', async () => {
    const developer = await login(app, 'developer');
    const security = await login(app, 'security');
    const created = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: authHeaders(developer),
      payload: validAgent,
    });
    const { id } = created.json() as { id: string };
    await app.inject({ method: 'POST', url: `/api/agents/${id}/submit`, headers: authHeaders(developer) });

    const rejected = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/security/decision`,
      headers: authHeaders(security),
      payload: { decision: 'rejected', comment: '権限が過剰です。読み取り専用にしてください。' },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().result.agentStatus).toBe('rejected');

    const updated = await app.inject({
      method: 'PUT',
      url: `/api/agents/${id}`,
      headers: authHeaders(developer),
      payload: { ...validAgent, prohibitions: '・設定の変更は行わない\n・本番環境への接続は行わない\n・読み取り専用を厳守する' },
    });
    expect(updated.statusCode).toBe(200);
    const resubmitted = await app.inject({ method: 'POST', url: `/api/agents/${id}/submit`, headers: authHeaders(developer) });
    expect(resubmitted.statusCode).toBe(200);
    expect(resubmitted.json().result.version).toBe(2);
  });

  it('L0はセキュリティ審査なしで公開できる', async () => {
    const developer = await login(app, 'developer');
    const approver = await login(app, 'approver');
    const admin = await login(app, 'admin');
    const created = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: authHeaders(developer),
      payload: { ...validAgent, tools: ['doc-search'], knowledge: ['work-rules'] },
    });
    const { id } = created.json() as { id: string };
    const submitted = await app.inject({ method: 'POST', url: `/api/agents/${id}/submit`, headers: authHeaders(developer) });
    expect(submitted.statusCode).toBe(200);
    expect(submitted.json().result.riskLevel).toBe(0);
    expect(submitted.json().result.route.map((s: { key: string }) => s.key)).toEqual([
      'auto_check',
      'business',
      'final',
      'publish',
    ]);
    await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/business/decision`,
      headers: authHeaders(approver),
      payload: { decision: 'approved', comment: 'L0の業務承認' },
    });
    const published = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/final/decision`,
      headers: authHeaders(admin),
      payload: { decision: 'approved', comment: 'L0の最終承認' },
    });
    expect(published.statusCode).toBe(200);
    expect(published.json().result.agentStatus).toBe('published');
  });

  it('L4は最終承認が2名必要で、同一ロールの2回承認を拒否する', async () => {
    const developer = await login(app, 'developer');
    const security = await login(app, 'security');
    const approver = await login(app, 'approver');
    const user = await login(app, 'user');
    const admin = await login(app, 'admin');
    const created = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: authHeaders(developer),
      payload: { ...validAgent, tools: ['prod-db-write'], knowledge: ['work-rules'] },
    });
    const { id } = created.json() as { id: string };
    const submitted = await app.inject({ method: 'POST', url: `/api/agents/${id}/submit`, headers: authHeaders(developer) });
    expect(submitted.statusCode).toBe(200);
    const result = submitted.json().result;
    expect(result.riskLevel).toBe(4);
    expect(result.route.map((s: { key: string }) => s.key)).toEqual([
      'auto_check',
      'security',
      'trial',
      'business',
      'final',
      'publish',
    ]);
    expect(result.route.find((s: { key: string }) => s.key === 'final').requiredApprovals).toBe(2);

    await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/security/decision`,
      headers: authHeaders(security),
      payload: { decision: 'approved', comment: 'L4のセキュリティ審査' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/trial/decision`,
      headers: authHeaders(user),
      payload: { decision: 'approved', comment: '7日間の試験運用を評価' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/business/decision`,
      headers: authHeaders(approver),
      payload: { decision: 'approved', comment: 'L4の業務承認' },
    });

    const firstFinal = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/final/decision`,
      headers: authHeaders(admin),
      payload: { decision: 'approved', comment: '1人目の最終承認' },
    });
    expect(firstFinal.statusCode).toBe(200);
    expect(firstFinal.json().result.agentStatus).toBe('in_review');
    expect(firstFinal.json().result.published).toBe(false);

    // L4 は未承認のロールだけに次の作業が残る。
    for (const [cookie, remaining] of [[admin, 0], [security, 1]] as const) {
      const headers = authHeaders(cookie);
      const dashboard = await app.inject({ method: 'GET', url: '/api/dashboard', headers });
      const reviews = await app.inject({ method: 'GET', url: '/api/agents?view=review', headers });
      expect(dashboard.json().dashboard.counts.pendingMyTurn).toBe(remaining);
      expect(dashboard.json().dashboard.pendingReviews).toHaveLength(remaining);
      expect(reviews.json().agents).toHaveLength(remaining);
    }

    const sameRole = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/final/decision`,
      headers: authHeaders(admin),
      payload: { decision: 'approved', comment: '同一ロールで2回目' },
    });
    expect(sameRole.statusCode).toBe(409);

    const secondFinal = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/final/decision`,
      headers: authHeaders(security),
      payload: { decision: 'approved', comment: '2人目の最終承認' },
    });
    expect(secondFinal.statusCode).toBe(200);
    expect(secondFinal.json().result.agentStatus).toBe('published');
  });

  it('差し戻しには理由が必要', async () => {
    const developer = await login(app, 'developer');
    const security = await login(app, 'security');
    const created = await app.inject({
      method: 'POST',
      url: '/api/agents',
      headers: authHeaders(developer),
      payload: validAgent,
    });
    const { id } = created.json() as { id: string };
    await app.inject({ method: 'POST', url: `/api/agents/${id}/submit`, headers: authHeaders(developer) });
    const rejected = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/reviews/security/decision`,
      headers: authHeaders(security),
      payload: { decision: 'rejected', comment: '' },
    });
    expect(rejected.statusCode).toBe(400);
  });
});

describe('カタログと利用申請', () => {
  it('L2は管理者が承認し、申請者が鍵を受け取って返却する', async () => {
    const { id } = await createPublishedAgent(app);
    const user = await login(app, 'user');
    const created = await app.inject({
      method: 'POST',
      url: '/api/usage-requests',
      headers: authHeaders(user),
      payload: {
        agentId: id,
        purpose: '現場の設定確認を効率化するため',
        department: '土木本部',
        periodStart: new Date().toISOString().slice(0, 10),
        periodEnd: new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10),
      },
    });
    expect(created.statusCode).toBe(201);
    const requestId = created.json().id as string;

    const approver = await login(app, 'approver');
    const denied = await app.inject({
      method: 'POST',
      url: `/api/usage-requests/${requestId}/decision`,
      headers: authHeaders(approver),
      payload: { decision: 'approved', comment: 'OK' },
    });
    expect(denied.statusCode).toBe(403);

    const admin = await login(app, 'admin');
    const approved = await app.inject({
      method: 'POST',
      url: `/api/usage-requests/${requestId}/decision`,
      headers: authHeaders(admin),
      payload: { decision: 'approved', comment: 'L2のため管理者承認' },
    });
    expect(approved.statusCode).toBe(200);
    expect(Object.keys(approved.json()).sort()).toEqual(['requestId', 'status']);
    expect(approved.json().status).toBe('approved');
    expect((await pool.query('select id from leases')).rowCount).toBe(0);
    const claimed = await app.inject({
      method: 'POST', url: `/api/usage-requests/${requestId}/claim`, headers: authHeaders(user),
    });
    expect(claimed.statusCode).toBe(200);
    const body = claimed.json();
    expect(body.lease.leaseNo).toMatch(/^LSE-/);
    expect(/^ahk_[0-9a-f]+$/.test(body.plainKey)).toBe(true);

    const stored = await pool.query(`select key_hash, key_prefix from leases where id = $1`, [body.lease.id]);
    expect(stored.rows[0].key_hash !== body.plainKey && stored.rows[0].key_hash.length === 64).toBe(true);
    expect(stored.rows[0].key_prefix === body.plainKey.slice(0, 12)).toBe(true);

    const twice = await app.inject({
      method: 'POST',
      url: `/api/usage-requests/${requestId}/decision`,
      headers: authHeaders(admin),
      payload: { decision: 'approved', comment: '再実行' },
    });
    expect(twice.statusCode).toBe(409);

    const returned = await app.inject({
      method: 'POST',
      url: `/api/leases/${body.lease.id}/return`,
      headers: authHeaders(user),
      payload: { reason: '利用終了' },
    });
    expect(returned.statusCode).toBe(200);
    const request = await app.inject({ method: 'GET', url: '/api/usage-requests', headers: authHeaders(user) });
    expect(request.json().requests[0].status).toBe('returned');
  });

  it('停止中のエージェントは利用申請できない', async () => {
    const { id } = await createPublishedAgent(app);
    const admin = await login(app, 'admin');
    const suspended = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/suspend`,
      headers: authHeaders(admin),
      payload: { scope: 'agent', reason: '異常行動を検知したため（テスト）' },
    });
    expect(suspended.statusCode).toBe(200);
    const user = await login(app, 'user');
    const request = await app.inject({
      method: 'POST',
      url: '/api/usage-requests',
      headers: authHeaders(user),
      payload: {
        agentId: id,
        purpose: '利用したい',
        department: '土木本部',
        periodStart: new Date().toISOString().slice(0, 10),
        periodEnd: new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10),
      },
    });
    expect(request.statusCode).toBe(409);
  });
});

describe('緊急停止と監査ログ', () => {
  it('停止すると有効な貸出の鍵が失効し、再開できる', async () => {
    const { id } = await createPublishedAgent(app);
    const user = await login(app, 'user');
    const admin = await login(app, 'admin');
    const request = await app.inject({
      method: 'POST',
      url: '/api/usage-requests',
      headers: authHeaders(user),
      payload: {
        agentId: id,
        purpose: '利用テスト',
        department: '土木本部',
        periodStart: new Date().toISOString().slice(0, 10),
        periodEnd: new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10),
      },
    });
    const requestId = request.json().id as string;
    const approved = await app.inject({
      method: 'POST',
      url: `/api/usage-requests/${requestId}/decision`,
      headers: authHeaders(admin),
      payload: { decision: 'approved', comment: 'OK' },
    });
    expect(approved.statusCode).toBe(200);
    const claimed = await app.inject({
      method: 'POST', url: `/api/usage-requests/${requestId}/claim`, headers: authHeaders(user),
    });
    expect(claimed.statusCode).toBe(200);
    const leaseId = claimed.json().lease.id as string;

    const suspended = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/suspend`,
      headers: authHeaders(admin),
      payload: { scope: 'agent', reason: '異常を検知したため停止する（テスト）' },
    });
    expect(suspended.statusCode).toBe(200);
    expect(suspended.json().result.revokedLeases).toBe(1);
    const lease = await pool.query(`select status from leases where id = $1`, [leaseId]);
    expect(lease.rows[0].status).toBe('revoked');

    const reopen = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/resume-requests`,
      headers: authHeaders(admin),
      payload: { reason: '原因を確認し再発防止策を実施したため' },
    });
    expect(reopen.statusCode).toBe(200);
    const resumed = await app.inject({ method: 'POST', url: `/api/resume-requests/${reopen.json().id}/decision`,
      headers: authHeaders(admin), payload: { decision: 'approved' } });
    expect(resumed.statusCode).toBe(200);
    const detail = await app.inject({ method: 'GET', url: `/api/agents/${id}`, headers: authHeaders(admin) });
    expect(detail.json().agent.status).toBe('published');
  });

  it('セキュリティ担当は1体停止できるが全体停止はできない', async () => {
    const { id } = await createPublishedAgent(app);
    const security = await login(app, 'security');
    const single = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/suspend`,
      headers: authHeaders(security),
      payload: { scope: 'agent', reason: 'セキュリティ判断で停止（テスト）' },
    });
    expect(single.statusCode).toBe(200);
    const all = await app.inject({
      method: 'POST',
      url: `/api/agents/${id}/suspend`,
      headers: authHeaders(security),
      payload: { scope: 'all', reason: '全停止のテスト' },
    });
    expect(all.statusCode).toBe(403);
  });

  it('監査ログの改ざんを検知する', async () => {
    const admin = await login(app, 'admin');
    await createPublishedAgent(app);
    const before = await app.inject({ method: 'GET', url: '/api/audit-logs/verify', headers: authHeaders(admin) });
    expect(before.json().verification.valid).toBe(true);

    await pool.query(`update audit_logs set detail = '{"tampered":true}'::jsonb where seq = 3`);
    const after = await app.inject({ method: 'GET', url: '/api/audit-logs/verify', headers: authHeaders(admin) });
    expect(after.json().verification.valid).toBe(false);
    expect(after.json().verification.firstInvalidSeq).toBe(3);
  });

  it('監査ログは権限のある役割だけが閲覧できる', async () => {
    const user = await login(app, 'user');
    const denied = await app.inject({ method: 'GET', url: '/api/audit-logs', headers: authHeaders(user) });
    expect(denied.statusCode).toBe(403);
    const auditor = await login(app, 'auditor');
    const allowed = await app.inject({ method: 'GET', url: '/api/audit-logs', headers: authHeaders(auditor) });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().logs.length).toBeGreaterThan(0);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- 動的なJSONレスポンスを検証するE2Eクライアント */
/**
 * Cloudflare Tunnel 経由の Preview API に対して、主要3フローを HTTP で通す E2E 検証。
 * 画面ではなく API の実経路（Cloudflare → API → PostgreSQL）を確認する。
 *
 * 実行: pnpm --filter @agenthub/api e2e:preview
 * 環境変数: PREVIEW_API_URL（既定 https://agenthub-api-mvp.mirai-dx-platform.com）
 */
import { createPool } from '../src/db';

const BASE = process.env.PREVIEW_API_URL ?? 'https://agenthub-api-mvp.mirai-dx-platform.com';
const PIN = '1234';

interface StepResult {
  step: string;
  ok: boolean;
  detail: string;
}

const results: StepResult[] = [];

function record(step: string, ok: boolean, detail: string): void {
  results.push({ step, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${step} :: ${detail}`);
  if (!ok) throw new Error(`${step}: ${detail}`);
}

class Client {
  private cookie = '';

  async request(path: string, init: RequestInit = {}): Promise<{ status: number; body: any; headers: Headers }> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined) headers.set('content-type', 'application/json');
    if (this.cookie) headers.set('cookie', this.cookie);
    const response = await fetch(`${BASE}${path}`, { ...init, headers, redirect: 'manual' });
    const setCookies = response.headers.getSetCookie?.() ?? [];
    for (const value of setCookies) {
      const pair = value.split(';')[0];
      if (pair.includes('agenthub_session=')) this.cookie = pair;
    }
    const text = await response.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, body, headers: response.headers };
  }

  get(path: string) {
    return this.request(path, { method: 'GET' });
  }
  post(path: string, payload?: unknown) {
    // Tunnel 経由の本文なしPOSTは octet-stream になるため、常にJSON本文を送る。
    return this.request(path, { method: 'POST', body: JSON.stringify(payload ?? {}) });
  }
}

async function login(loginId: string): Promise<Client> {
  const client = new Client();
  const response = await client.post('/api/auth/login', { login: loginId, pin: PIN });
  if (response.status !== 200) throw new Error(`login ${loginId} failed: ${JSON.stringify(response.body)}`);
  return client;
}

async function main(): Promise<void> {
  const startedAt = new Date();
  const stamp = startedAt.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const uniqueName = `[E2E] 設定診断 ${stamp}`;

  const health = await fetch(`${BASE}/api/health`);
  const healthBody = (await health.json()) as { status: string; db: string };
  record('health', health.status === 200 && healthBody.db === 'ok', `${health.status} db=${healthBody.db} (${BASE})`);

  const developer = await login('developer');
  const security = await login('security');
  const approver = await login('approver');
  const admin = await login('admin');
  const user = await login('user');
  record('login 5 roles', true, 'developer/security/approver/admin/user');

  // ---- Flow 1: 作成 → 自動チェック → 段階審査 → 公開 ----
  const created = await developer.post('/api/agents', {
    name: uniqueName,
    purpose: 'E2E検証用に業務サーバの設定を読み取り、差分を報告する',
    templateKey: 'inspect',
    department: '情報システム',
    ownerName: '田中 開発',
    deputyName: '佐藤 基盤',
    userScope: 'hq',
    modelKey: 'std',
    instructions:
      'あなたは調査係です。読み取りだけを行い、設定は変更しないでください。見つけた差分を影響度付きで報告してください。',
    prohibitions: '・設定の変更は行わない\n・本番環境への接続は行わない',
    tools: ['device-config-read'],
    knowledge: ['it-helpdesk-faq'],
    guards: { pii: true, inj: true, cite: false, human: true, rate: true },
  });
  if (created.status !== 201) throw new Error(`create failed: ${JSON.stringify(created.body)}`);
  const agentId = created.body.id as string;
  record('flow1 create draft', true, `agent=${agentId}`);

  const submitted = await developer.post(`/api/agents/${agentId}/submit`);
  record(
    'flow1 submit (auto checks + sandbox)',
    submitted.status === 200 && submitted.body.result.riskLevel === 2,
    `status=${submitted.body.result?.status} risk=L${submitted.body.result?.riskLevel} route=${submitted.body.result?.route?.map((r: { key: string }) => r.key).join('>')}`,
  );

  const securityDecision = await security.post(`/api/agents/${agentId}/reviews/security/decision`, {
    decision: 'approved',
    comment: 'E2E: 権限は最小限（読み取りのみ）',
  });
  record('flow1 security review', securityDecision.status === 200, `step=${securityDecision.body.result?.stepStatus}`);

  const approverDecision = await approver.post(`/api/agents/${agentId}/reviews/business/decision`, {
    decision: 'approved',
    comment: 'E2E: 業務目的を確認',
  });
  record('flow1 business approval', approverDecision.status === 200, `agent=${approverDecision.body.result?.agentStatus}`);

  const finalDecision = await admin.post(`/api/agents/${agentId}/reviews/final/decision`, {
    decision: 'approved',
    comment: 'E2E: 公開を承認',
  });
  record(
    'flow1 final approval -> publish',
    finalDecision.status === 200 && finalDecision.body.result?.agentStatus === 'published',
    `agentCode=${finalDecision.body.result?.agentCode}`,
  );
  const agentCode = finalDecision.body.result?.agentCode as string;

  const detail = await admin.get(`/api/agents/${agentId}`);
  const allApproved = (detail.body.agent?.reviews ?? []).every((r: { status: string }) => r.status === 'approved');
  record('flow1 detail persisted', detail.status === 200 && detail.body.agent.status === 'published' && allApproved, `status=${detail.body.agent?.status} stepsApproved=${allApproved}`);

  // ---- Flow 2: カタログ → 利用申請 → 承認 → 鍵 → 返却 ----
  const catalog = await user.get('/api/agents?view=catalog');
  const inCatalog = (catalog.body.agents ?? []).some((a: { id: string }) => a.id === agentId);
  record('flow2 catalog lists published agent', catalog.status === 200 && inCatalog, `count=${catalog.body.agents?.length}`);

  const request1 = await user.post('/api/usage-requests', {
    agentId,
    purpose: 'E2E: 設定確認業務で利用するため',
    department: '土木本部',
    periodStart: new Date().toISOString().slice(0, 10),
    periodEnd: new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10),
  });
  record('flow2 usage request', request1.status === 201, `request=${request1.body.id}`);
  const requestId = request1.body.id as string;

  const approve1 = await admin.post(`/api/usage-requests/${requestId}/decision`, {
    decision: 'approved',
    comment: 'E2E: L2のため基盤管理者が承認',
  });
  const plainKey = approve1.body.plainKey as string;
  record(
    'flow2 approve + issue key',
    approve1.status === 200 && typeof plainKey === 'string' && plainKey.startsWith('ahk_'),
    `lease=${approve1.body.lease?.leaseNo} prefix=${approve1.body.lease?.keyPrefix}`,
  );
  const leaseId = approve1.body.lease?.id as string;

  // ---- Flow 3: 緊急停止 → 鍵失効 → 再開 ----
  const suspended = await admin.post(`/api/agents/${agentId}/suspend`, {
    scope: 'agent',
    reason: 'E2E: 異常を検知した想定で停止する',
  });
  record(
    'flow3 suspend + revoke keys',
    suspended.status === 200 && suspended.body.result?.revokedLeases >= 1,
    `suspended=${suspended.body.result?.suspended?.length} revokedLeases=${suspended.body.result?.revokedLeases}`,
  );

  const whileSuspended = await user.post('/api/usage-requests', {
    agentId,
    purpose: 'E2E: 停止中の申請は拒否されるべき',
    department: '土木本部',
    periodStart: new Date().toISOString().slice(0, 10),
    periodEnd: new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10),
  });
  record('flow3 blocked while suspended', whileSuspended.status === 409, `status=${whileSuspended.status} code=${whileSuspended.body?.error?.code}`);

  const resumed = await admin.post(`/api/agents/${agentId}/resume`, {
    reason: 'E2E: 原因確認と再発防止を確認したため',
  });
  record('flow3 resume', resumed.status === 200, `status=${resumed.status}`);

  // ---- 返却（新しい申請で）----
  const request2 = await user.post('/api/usage-requests', {
    agentId,
    purpose: 'E2E: 返却フローの確認',
    department: '土木本部',
    periodStart: new Date().toISOString().slice(0, 10),
    periodEnd: new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10),
  });
  const approve2 = await admin.post(`/api/usage-requests/${request2.body.id}/decision`, {
    decision: 'approved',
    comment: 'E2E: 返却確認用',
  });
  const lease2 = approve2.body.lease?.id as string;
  const returned = await user.post(`/api/leases/${lease2}/return`, { reason: 'E2E: 利用終了' });
  record('flow2 return lease', returned.status === 200, `lease=${approve2.body.lease?.leaseNo}`);

  // ---- 監査ログ ----
  const verification = await admin.get('/api/audit-logs/verify');
  record(
    'audit chain verify',
    verification.status === 200 && verification.body.verification?.valid === true,
    `valid=${verification.body.verification?.valid} count=${verification.body.verification?.count}`,
  );

  // ---- DB 直接確認（保存の実体）----
  const pool = createPool('app');
  try {
    const agentRow = await pool.query(
      `select status, agent_id, risk_level, version from agents where id = $1`,
      [agentId],
    );
    record(
      'db: agent persisted',
      agentRow.rows[0]?.status === 'published' && agentRow.rows[0]?.agent_id === agentCode,
      `status=${agentRow.rows[0]?.status} agent_id=${agentRow.rows[0]?.agent_id} version=${agentRow.rows[0]?.version}`,
    );
    const leaseRow = await pool.query(`select key_hash, key_prefix, status from leases where id = $1`, [leaseId]);
    record(
      'db: lease key hashed, not plaintext',
      leaseRow.rows[0]?.key_hash !== plainKey && /^[0-9a-f]{64}$/.test(leaseRow.rows[0]?.key_hash ?? ''),
      `status=${leaseRow.rows[0]?.status} hashLen=${(leaseRow.rows[0]?.key_hash ?? '').length} prefixMatch=${leaseRow.rows[0]?.key_prefix === plainKey.slice(0, 12)}`,
    );
    const auditCount = await pool.query(`select count(*)::int as count from audit_logs where target_id = $1`, [agentId]);
    record('db: audit events for agent', auditCount.rows[0].count >= 5, `events=${auditCount.rows[0].count}`);
  } finally {
    await pool.end();
  }

  const passed = results.every((r) => r.ok);
  console.log('\n===== SUMMARY =====');
  console.log(
    JSON.stringify(
      {
        base: BASE,
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        agentId,
        agentCode,
        steps: results.length,
        passed: results.filter((r) => r.ok).length,
        failed: results.filter((r) => !r.ok).length,
        ok: passed,
      },
      null,
      2,
    ),
  );
  if (!passed) process.exitCode = 1;
}

main().catch((error) => {
  console.error('E2E FAILED:', error instanceof Error ? error.message : error);
  console.log(
    JSON.stringify(
      {
        base: BASE,
        steps: results.length,
        passed: results.filter((r) => r.ok).length,
        failed: results.filter((r) => !r.ok).length,
        ok: false,
        lastStep: results[results.length - 1]?.step,
      },
      null,
      2,
    ),
  );
  process.exit(1);
});

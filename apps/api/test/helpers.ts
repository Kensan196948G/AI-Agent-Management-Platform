import type { FastifyInstance } from 'fastify';
import type { Role } from '@agenthub/shared';
import { buildApp } from '../src/app';
import { createPool, type DbPool } from '../src/db';
import { hashPinSync } from '../src/security';

export const TEST_USERS: Array<{ id: string; login: string; name: string; role: Role; department: string }> = [
  { id: '0a000000-0000-4000-8000-000000000001', login: 'admin', name: '佐藤 基盤', role: 'admin', department: '情報システム' },
  { id: '0a000000-0000-4000-8000-000000000002', login: 'developer', name: '田中 開発', role: 'developer', department: '情報システム' },
  { id: '0a000000-0000-4000-8000-000000000003', login: 'security', name: '高橋 守', role: 'security', department: '情報システム' },
  { id: '0a000000-0000-4000-8000-000000000004', login: 'approver', name: '鈴木 承認', role: 'approver', department: '管理本部' },
  { id: '0a000000-0000-4000-8000-000000000005', login: 'user', name: '山田 太郎', role: 'user', department: '土木本部' },
  { id: '0a000000-0000-4000-8000-000000000006', login: 'auditor', name: '伊藤 監査', role: 'auditor', department: '経営企画部' },
];

export interface TestContext {
  app: FastifyInstance;
  pool: DbPool;
}

export async function createTestContext(): Promise<TestContext> {
  const pool = createPool('test');
  const app = await buildApp({ pool, logger: false });
  return { app, pool };
}

export async function resetDatabase(pool: DbPool): Promise<void> {
  await pool.query(`truncate table audit_logs, leases, usage_requests, review_decisions, review_steps,
    sandbox_tests, auto_checks, agent_guards, agent_tools, agent_knowledge, agents, sessions,
    app_users, tools, knowledge_sources, ai_models restart identity cascade`);
  await pool.query(`alter sequence agent_code_seq restart with 1`);
  await pool.query(`alter sequence request_no_seq restart with 1`);
  await pool.query(`alter sequence lease_no_seq restart with 1`);
  const { salt, hash } = hashPinSync('1234');
  for (const user of TEST_USERS) {
    await pool.query(
      `insert into app_users (id, login, name, role, department, password_salt, password_hash, is_demo)
       values ($1,$2,$3,$4,$5,$6,$7,true)`,
      [user.id, user.login, user.name, user.role, user.department, salt, hash],
    );
  }
  const tools: Array<[string, string, string, number]> = [
    ['doc-search', '規程文書検索', '読取', 0],
    ['device-config-read', '機器設定の読み取り', '読取', 2],
    ['ticket-create', 'チケット起票', '書込', 2],
    ['prod-db-write', '業務DB（本番）書き込み', '書込', 4],
    ['mail-send', 'メール送信', '送信', 3],
  ];
  for (const [key, name, operation, level] of tools) {
    await pool.query(`insert into tools (key, name, operation, level, approved, description) values ($1,$2,$3,$4,true,'')`, [
      key,
      name,
      operation,
      level,
    ]);
  }
  await pool.query(`insert into knowledge_sources (key, name, level, pii, approved) values
    ('work-rules','就業規則・社内規程',0,false,true),
    ('partner-ledger','協力会社台帳（担当者連絡先を含む）',2,true,true)`);
  await pool.query(`insert into ai_models (key, name, approved) values ('std','会社承認モデル（標準）',true)`);
}

export async function login(app: FastifyInstance, loginId: string, pin = '1234'): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { login: loginId, pin },
  });
  if (response.statusCode !== 200) throw new Error(`login failed for ${loginId}: ${response.body}`);
  const setCookie = response.headers['set-cookie'];
  const cookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!cookie) throw new Error('no session cookie');
  return cookie.split(';')[0];
}

export function authHeaders(cookie: string): Record<string, string> {
  return { cookie };
}

export const validAgent = {
  name: 'テスト用エージェント',
  purpose: 'テスト用に業務サーバの設定を読み取り、差分を報告する',
  templateKey: 'inspect' as const,
  department: '情報システム',
  ownerName: '田中 開発',
  deputyName: '佐藤 基盤',
  userScope: 'hq' as const,
  modelKey: 'std',
  instructions:
    'あなたは調査係です。読み取りだけを行い、設定は変更しないでください。見つけた差分を報告してください。',
  prohibitions: '・設定の変更は行わない\n・本番環境への接続は行わない',
  tools: ['device-config-read'],
  knowledge: ['work-rules'],
  guards: { pii: true, inj: true, cite: false, human: true, rate: true as const },
};

/** 公開済みエージェントを1体作る（フローを通す）。 */
export async function createPublishedAgent(
  app: FastifyInstance,
): Promise<{ id: string; cookieByRole: Record<string, string> }> {
  const developer = await login(app, 'developer');
  const created = await app.inject({
    method: 'POST',
    url: '/api/agents',
    headers: authHeaders(developer),
    payload: validAgent,
  });
  if (created.statusCode !== 201) throw new Error(`create failed: ${created.body}`);
  const { id } = created.json() as { id: string };
  const submitted = await app.inject({ method: 'POST', url: `/api/agents/${id}/submit`, headers: authHeaders(developer) });
  if (submitted.statusCode !== 200) throw new Error(`submit failed: ${submitted.body}`);
  const security = await login(app, 'security');
  const approver = await login(app, 'approver');
  const admin = await login(app, 'admin');
  await app.inject({
    method: 'POST',
    url: `/api/agents/${id}/reviews/security/decision`,
    headers: authHeaders(security),
    payload: { decision: 'approved', comment: '権限は最小限です' },
  });
  await app.inject({
    method: 'POST',
    url: `/api/agents/${id}/reviews/business/decision`,
    headers: authHeaders(approver),
    payload: { decision: 'approved', comment: '業務目的を確認しました' },
  });
  const published = await app.inject({
    method: 'POST',
    url: `/api/agents/${id}/reviews/final/decision`,
    headers: authHeaders(admin),
    payload: { decision: 'approved', comment: '公開を承認します' },
  });
  if (published.statusCode !== 200) throw new Error(`publish failed: ${published.body}`);
  return { id, cookieByRole: { developer, security, approver, admin } };
}

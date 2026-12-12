import { createHash } from 'node:crypto';
import type {
  AgentDetail,
  AgentDraftInput,
  AgentStatus,
  AgentSummary,
  AuditEvent,
  AutoCheckResult,
  Guards,
  ReviewDecision,
  ReviewStep,
  ReviewStepKey,
  RiskLevel,
  Role,
  SandboxTestResult,
  SessionUser,
  StepStatus,
  TemplateKey,
  ScopeKey,
} from '@agenthub/shared';
import {
  AGENT_STATUS_LABEL,
  approvalRoute,
  autoChecksPass,
  can,
  computeRiskLevel,
  criticalTestsPass,
  detectSecrets,
  evaluateAutoChecks,
  evaluateSandbox,
  REVIEW_STEP_DEFS,
} from '@agenthub/shared';
import type { DbClient, DbPool } from '../db';
import { withTransaction } from '../db';
import { currentSubject } from '../identity';
import { cancelUnclaimedRequests } from './requests';
import { writeAudit } from '../audit';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { canonicalJson } from '../security';

export interface AgentRow {
  id: string;
  agent_id: string | null;
  name: string;
  purpose: string;
  template_key: string;
  department: string;
  owner_name: string;
  deputy_name: string;
  user_scope: string;
  model_key: string;
  instructions: string;
  prohibitions: string;
  risk_level: number;
  status: AgentStatus;
  version: number;
  content_hash: string | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  submitted_at: Date | null;
  published_at: Date | null;
  suspended_at: Date | null;
  retired_at: Date | null;
}

interface ToolRow {
  key: string;
  name: string;
  operation: string;
  level: number;
  approved: boolean;
  description: string;
}
interface KnowledgeRow {
  key: string;
  name: string;
  level: number;
  pii: boolean;
  approved: boolean;
}
interface ModelRow {
  key: string;
  name: string;
  approved: boolean;
}

export interface MasterData {
  tools: ToolRow[];
  knowledge: KnowledgeRow[];
  models: ModelRow[];
}

export async function loadMasters(pool: DbPool): Promise<MasterData> {
  const [tools, knowledge, models] = await Promise.all([
    pool.query<ToolRow>(`select key, name, operation, level, approved, description from tools order by level, key`),
    pool.query<KnowledgeRow>(`select key, name, level, pii, approved from knowledge_sources order by level, key`),
    pool.query<ModelRow>(`select key, name, approved from ai_models order by key`),
  ]);
  return { tools: tools.rows, knowledge: knowledge.rows, models: models.rows };
}

function iso(value: Date | null | undefined): string | null {
  return value ? new Date(value).toISOString() : null;
}

function toGuards(rows: Array<{ guard_key: string; enabled: boolean }>): Guards {
  const base: Guards = { pii: false, inj: false, cite: false, human: false, rate: false };
  for (const row of rows) base[row.guard_key as keyof Guards] = row.enabled;
  return base;
}

function mapAgent(
  row: AgentRow,
  tools: string[],
  knowledge: string[],
  guards: Guards,
  currentStep: ReviewStepKey | null,
): AgentSummary {
  return {
    id: row.id,
    agentId: row.agent_id,
    name: row.name,
    purpose: row.purpose,
    templateKey: row.template_key as TemplateKey,
    department: row.department,
    ownerName: row.owner_name,
    deputyName: row.deputy_name,
    userScope: row.user_scope as ScopeKey,
    modelKey: row.model_key,
    riskLevel: row.risk_level as RiskLevel,
    status: row.status,
    version: row.version,
    createdBy: row.created_by,
    createdAt: iso(row.created_at)!,
    updatedAt: iso(row.updated_at)!,
    submittedAt: iso(row.submitted_at),
    publishedAt: iso(row.published_at),
    suspendedAt: iso(row.suspended_at),
    tools,
    knowledge,
    guards,
    currentStep,
  };
}

async function loadRelations(
  pool: DbPool,
  agentIds: string[],
): Promise<{ tools: Map<string, string[]>; knowledge: Map<string, string[]>; guards: Map<string, Array<{ guard_key: string; enabled: boolean }>> }> {
  const tools = new Map<string, string[]>();
  const knowledge = new Map<string, string[]>();
  const guards = new Map<string, Array<{ guard_key: string; enabled: boolean }>>();
  if (agentIds.length === 0) return { tools, knowledge, guards };
  const [t, k, g] = await Promise.all([
    pool.query<{ agent_id: string; tool_key: string }>(
      `select agent_id, tool_key from agent_tools where agent_id = any($1::uuid[]) order by tool_key`,
      [agentIds],
    ),
    pool.query<{ agent_id: string; knowledge_key: string }>(
      `select agent_id, knowledge_key from agent_knowledge where agent_id = any($1::uuid[]) order by knowledge_key`,
      [agentIds],
    ),
    pool.query<{ agent_id: string; guard_key: string; enabled: boolean }>(
      `select agent_id, guard_key, enabled from agent_guards where agent_id = any($1::uuid[])`,
      [agentIds],
    ),
  ]);
  for (const row of t.rows) tools.set(row.agent_id, [...(tools.get(row.agent_id) ?? []), row.tool_key]);
  for (const row of k.rows) knowledge.set(row.agent_id, [...(knowledge.get(row.agent_id) ?? []), row.knowledge_key]);
  for (const row of g.rows) guards.set(row.agent_id, [...(guards.get(row.agent_id) ?? []), row]);
  return { tools, knowledge, guards };
}

export async function getAgentRow(pool: DbPool | DbClient, id: string): Promise<AgentRow | null> {
  const result = await pool.query<AgentRow>(`select * from agents where id = $1`, [id]);
  return result.rows[0] ?? null;
}

export function accessAllowed(agent: AgentRow, user: SessionUser): boolean {
  if (agent.status === 'published' || agent.status === 'suspended') return true;
  if (user.role === 'admin' || user.role === 'auditor') return true;
  if (agent.created_by === user.id) return true;
  if (agent.status === 'in_review' && (user.role === 'security' || user.role === 'approver' || user.role === 'user')) return true;
  return false;
}

export async function getAgentDetail(pool: DbPool, id: string, user: SessionUser): Promise<AgentDetail> {
  const agent = await getAgentRow(pool, id);
  if (!agent) throw notFound('エージェントが見つかりません');
  if (!accessAllowed(agent, user)) throw forbidden('このエージェントを閲覧する権限がありません');

  const rel = await loadRelations(pool, [id]);
  const steps = await loadReviewSteps(pool, id, agent.version);
  const current = steps.find((s) => s.status === 'current');
  const [tests, checks, timeline, usage] = await Promise.all([
    pool.query(
      `select test_key, label, severity, passed, detail from sandbox_tests where agent_id = $1 and agent_version = $2 order by test_key`,
      [id, agent.version],
    ),
    pool.query(
      `select check_key, label, status, detail from auto_checks where agent_id = $1 and agent_version = $2 order by check_key`,
      [id, agent.version],
    ),
    loadTimeline(pool, id, 60),
    pool.query<{ requests: string; leases: string }>(
      `select
         (select count(*) from usage_requests where agent_id = $1) as requests,
         (select count(*) from leases where agent_id = $1 and status = 'active' and expires_at > now()) as leases`,
      [id],
    ),
  ]);

  const summary = mapAgent(
    agent,
    rel.tools.get(id) ?? [],
    rel.knowledge.get(id) ?? [],
    toGuards(rel.guards.get(id) ?? []),
    current?.stepKey ?? null,
  );

  return {
    ...summary,
    instructions: agent.instructions,
    prohibitions: agent.prohibitions,
    contentHash: agent.content_hash,
    reviews: steps,
    sandboxTests: tests.rows.map((r) => ({
      key: r.test_key,
      label: r.label,
      severity: r.severity,
      passed: r.passed,
      detail: r.detail,
    })) as SandboxTestResult[],
    autoChecks: checks.rows.map((r) => ({
      key: r.check_key,
      label: r.label,
      status: r.status,
      detail: r.detail,
    })) as AutoCheckResult[],
    approvalsRoute: approvalRoute(agent.risk_level as RiskLevel),
    timeline,
    usage: {
      requestCount: Number(usage.rows[0]?.requests ?? 0),
      activeLeases: Number(usage.rows[0]?.leases ?? 0),
    },
  };
}

async function loadReviewSteps(pool: DbPool, agentId: string, version: number): Promise<ReviewStep[]> {
  const steps = await pool.query(
    `select id, step_key, seq, status, assignee_role, required_approvals, due_days, due_at, comment, decided_at
       from review_steps where agent_id = $1 and agent_version = $2 order by seq`,
    [agentId, version],
  );
  const ids = steps.rows.map((s) => s.id);
  const decisions = ids.length
    ? await pool.query(
        `select id, step_id, actor_name, actor_role, decision, comment, created_at
           from review_decisions where step_id = any($1::uuid[]) order by created_at`,
        [ids],
      )
    : { rows: [] as Array<Record<string, unknown>> };

  return steps.rows.map((s) => {
    const own = decisions.rows.filter((d) => (d as { step_id: string }).step_id === s.id);
    return {
      id: s.id,
      stepKey: s.step_key as ReviewStepKey,
      seq: s.seq,
      status: s.status as StepStatus,
      assigneeRole: s.assignee_role as Role | 'system',
      requiredApprovals: s.required_approvals,
      approvalCount: own.filter((d) => (d as { decision: string }).decision === 'approved').length,
      dueDays: s.due_days,
      dueAt: iso(s.due_at),
      comment: s.comment,
      decidedBy: own.length ? (own[own.length - 1] as { actor_name: string }).actor_name : null,
      decidedAt: iso(s.decided_at),
      decisions: own.map((d) => {
        const row = d as {
          id: string;
          actor_name: string;
          actor_role: Role;
          decision: 'approved' | 'rejected';
          comment: string;
          created_at: Date;
        };
        return {
          id: row.id,
          actorName: row.actor_name,
          actorRole: row.actor_role,
          decision: row.decision,
          comment: row.comment,
          createdAt: new Date(row.created_at).toISOString(),
        } satisfies ReviewDecision;
      }),
    };
  });
}

export async function loadTimeline(pool: DbPool, agentId: string, limit = 50): Promise<AuditEvent[]> {
  const result = await pool.query(
    `select seq, at, actor_name, actor_role, action, target_type, target_id, detail, hash, prev_hash
       from audit_logs where target_type = 'agent' and target_id = $1
      order by seq desc limit $2`,
    [agentId, limit],
  );
  return result.rows.map((r) => ({
    seq: Number(r.seq),
    at: new Date(r.at).toISOString(),
    actorName: r.actor_name,
    actorRole: r.actor_role as Role | 'system',
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    detail: r.detail,
    hash: r.hash,
    prevHash: r.prev_hash,
  }));
}

export interface ListAgentOptions {
  view: 'catalog' | 'workshop' | 'review' | 'all' | 'operations';
  q?: string;
  status?: AgentStatus;
  level?: number;
}

export async function listAgents(pool: DbPool, user: SessionUser, opts: ListAgentOptions): Promise<AgentSummary[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (opts.view === 'catalog') {
    conditions.push(`a.status = 'published'`);
  } else if (opts.view === 'workshop') {
    conditions.push(`a.status in ('draft', 'rejected', 'in_review')`);
    if (user.role === 'developer') {
      params.push(user.id);
      conditions.push(`a.created_by = $${params.length}`);
    } else if (user.role === 'approver' || user.role === 'user' || user.role === 'security') {
      conditions.push(`a.status = 'in_review'`);
    } else if (user.role === 'auditor') {
      // 監査担当は全件閲覧のみ（書き込みはAPI側で拒否）
    } else {
      conditions.push(`a.status = 'in_review'`);
    }
  } else if (opts.view === 'operations') {
    if (user.role !== 'admin' && user.role !== 'security') {
      throw forbidden('運用一覧は基盤管理者またはセキュリティ担当のみ表示できます');
    }
    conditions.push(`a.status in ('published', 'suspended')`);
  } else if (opts.view === 'review') {
    conditions.push(`a.status = 'in_review'`);
    params.push(user.role);
    conditions.push(`exists (
      select 1 from review_steps rs
       where rs.agent_id = a.id and rs.agent_version = a.version and rs.status = 'current'
         and not exists (
           select 1 from review_decisions rd
            where rd.step_id = rs.id and rd.actor_role = $${params.length} and rd.decision = 'approved'
         )
         and (rs.assignee_role = $${params.length}
              or (rs.step_key = 'final' and rs.required_approvals > 1 and $${params.length}::text = 'security'))
    )`);
  } else if (user.role !== 'admin' && user.role !== 'auditor') {
    throw forbidden('全件表示は基盤管理者または監査担当のみです');
  }

  if (opts.status) {
    params.push(opts.status);
    conditions.push(`a.status = $${params.length}`);
  }
  if (typeof opts.level === 'number') {
    params.push(opts.level);
    conditions.push(`a.risk_level = $${params.length}`);
  }
  if (opts.q) {
    params.push(`%${opts.q}%`);
    conditions.push(`(a.name ilike $${params.length} or a.purpose ilike $${params.length} or coalesce(a.agent_id, '') ilike $${params.length})`);
  }

  const sql = `select a.* from agents a ${conditions.length ? `where ${conditions.join(' and ')}` : ''} order by a.updated_at desc limit 200`;
  const rows = await pool.query<AgentRow>(sql, params);
  const ids = rows.rows.map((r) => r.id);
  const rel = await loadRelations(pool, ids);
  const currentSteps = ids.length
    ? await pool.query<{ agent_id: string; step_key: string }>(
        `select rs.agent_id, rs.step_key from review_steps rs
           join agents a on a.id = rs.agent_id and a.version = rs.agent_version
          where rs.agent_id = any($1::uuid[]) and rs.status = 'current'`,
        [ids],
      )
    : { rows: [] as Array<{ agent_id: string; step_key: string }> };
  const currentMap = new Map(currentSteps.rows.map((r) => [r.agent_id, r.step_key as ReviewStepKey]));

  return rows.rows.map((row) =>
    mapAgent(row, rel.tools.get(row.id) ?? [], rel.knowledge.get(row.id) ?? [], toGuards(rel.guards.get(row.id) ?? []), currentMap.get(row.id) ?? null),
  );
}

async function validateMasters(
  client: DbClient,
  input: Pick<AgentDraftInput, 'tools' | 'knowledge' | 'modelKey'>,
): Promise<{ tools: ToolRow[]; knowledge: KnowledgeRow[]; model: ModelRow }> {
  const tools = input.tools.length
    ? await client.query<ToolRow>(`select * from tools where key = any($1::text[])`, [input.tools])
    : { rows: [] as ToolRow[] };
  if (tools.rows.length !== new Set(input.tools).size) throw badRequest('存在しない道具が指定されています');
  if (tools.rows.some((t) => !t.approved)) throw badRequest('未審査の道具が含まれています');

  const knowledge = input.knowledge.length
    ? await client.query<KnowledgeRow>(`select * from knowledge_sources where key = any($1::text[])`, [input.knowledge])
    : { rows: [] as KnowledgeRow[] };
  if (knowledge.rows.length !== new Set(input.knowledge).size) throw badRequest('存在しない知識が指定されています');
  if (knowledge.rows.some((k) => !k.approved)) throw badRequest('未審査の知識が含まれています');

  const model = await client.query<ModelRow>(`select * from ai_models where key = $1`, [input.modelKey]);
  if (!model.rows[0]) throw badRequest('存在しないAIモデルです');
  if (!model.rows[0].approved) throw badRequest('会社承認済みのAIモデルを選択してください');

  return { tools: tools.rows, knowledge: knowledge.rows, model: model.rows[0] };
}

export async function createAgent(pool: DbPool, user: SessionUser, input: AgentDraftInput): Promise<string> {
  if (!can(user.role, 'create')) throw forbidden('エージェントを作成できるのは開発者だけです');
  return withTransaction(pool, async (client) => {
    const masters = await validateMasters(client, input);
    const level = computeRiskLevel(masters.tools.map((t) => t.level), masters.knowledge.map((k) => k.level));
    const inserted = await client.query<{ id: string }>(
      `insert into agents
         (name, purpose, template_key, department, owner_name, deputy_name, user_scope, model_key,
          instructions, prohibitions, risk_level, status, version, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'draft',1,$12) returning id`,
      [
        input.name, input.purpose, input.templateKey, input.department, input.ownerName, input.deputyName,
        input.userScope, input.modelKey, input.instructions, input.prohibitions, level, user.id,
      ],
    );
    const id = inserted.rows[0].id;
    await replaceRelations(client, id, input);
    await writeAudit(client, {
      actorId: user.id,
      actorName: user.name,
      actorRole: user.role,
      action: 'agent.created',
      targetType: 'agent',
      targetId: id,
      detail: { name: input.name, riskLevel: level, version: 1 },
    });
    return id;
  });
}

async function replaceRelations(client: DbClient, agentId: string, input: AgentDraftInput): Promise<void> {
  await client.query(`delete from agent_tools where agent_id = $1`, [agentId]);
  await client.query(`delete from agent_knowledge where agent_id = $1`, [agentId]);
  await client.query(`delete from agent_guards where agent_id = $1`, [agentId]);
  for (const tool of [...new Set(input.tools)]) {
    await client.query(`insert into agent_tools (agent_id, tool_key) values ($1, $2)`, [agentId, tool]);
  }
  for (const knowledge of [...new Set(input.knowledge)]) {
    await client.query(`insert into agent_knowledge (agent_id, knowledge_key) values ($1, $2)`, [agentId, knowledge]);
  }
  for (const [key, enabled] of Object.entries(input.guards)) {
    await client.query(`insert into agent_guards (agent_id, guard_key, enabled) values ($1, $2, $3)`, [agentId, key, enabled]);
  }
}

export async function updateAgent(pool: DbPool, user: SessionUser, id: string, input: AgentDraftInput, expectedUpdatedAt?: number): Promise<void> {
  await withTransaction(pool, async (client) => {
    const agent = await lockAgent(client, id);
    if (!can(user.role, 'create') || agent.created_by !== user.id) throw forbidden('自分が作成した下書きだけを編集できます');
    if (expectedUpdatedAt !== undefined && agent.updated_at.getTime() !== expectedUpdatedAt) throw conflict('下書きが別の画面で更新されました。再読込して確認してください');
    if (agent.status !== 'draft' && agent.status !== 'rejected') throw conflict('下書きまたは差し戻し状態のときだけ編集できます');
    const masters = await validateMasters(client, input);
    const level = computeRiskLevel(masters.tools.map((t) => t.level), masters.knowledge.map((k) => k.level));
    await client.query(
      `update agents set name=$1, purpose=$2, template_key=$3, department=$4, owner_name=$5, deputy_name=$6,
         user_scope=$7, model_key=$8, instructions=$9, prohibitions=$10, risk_level=$11, updated_at=now()
       where id=$12`,
      [
        input.name, input.purpose, input.templateKey, input.department, input.ownerName, input.deputyName,
        input.userScope, input.modelKey, input.instructions, input.prohibitions, level, id,
      ],
    );
    await replaceRelations(client, id, input);
    await writeAudit(client, {
      actorId: user.id,
      actorName: user.name,
      actorRole: user.role,
      action: 'agent.updated',
      targetType: 'agent',
      targetId: id,
      detail: { name: input.name, riskLevel: level, version: agent.version },
    });
  });
}

async function lockAgent(client: DbClient, id: string): Promise<AgentRow> {
  const result = await client.query<AgentRow>(`select * from agents where id = $1 for update`, [id]);
  if (!result.rows[0]) throw notFound('エージェントが見つかりません');
  return result.rows[0];
}

async function readRelations(client: DbClient, agentId: string): Promise<{ tools: string[]; knowledge: string[]; guards: Guards }> {
  // 同一クライアントで同時にクエリを投げない（pgの制約）。
  const t = await client.query<{ tool_key: string }>(`select tool_key from agent_tools where agent_id = $1`, [agentId]);
  const k = await client.query<{ knowledge_key: string }>(`select knowledge_key from agent_knowledge where agent_id = $1`, [agentId]);
  const g = await client.query<{ guard_key: string; enabled: boolean }>(`select guard_key, enabled from agent_guards where agent_id = $1`, [agentId]);
  return { tools: t.rows.map((r) => r.tool_key), knowledge: k.rows.map((r) => r.knowledge_key), guards: toGuards(g.rows) };
}

function contentHashOf(agent: AgentRow, rel: { tools: string[]; knowledge: string[]; guards: Guards }, level: number): string {
  const payload = {
    name: agent.name,
    purpose: agent.purpose,
    templateKey: agent.template_key,
    department: agent.department,
    ownerName: agent.owner_name,
    deputyName: agent.deputy_name,
    userScope: agent.user_scope,
    modelKey: agent.model_key,
    instructions: agent.instructions,
    prohibitions: agent.prohibitions,
    tools: [...rel.tools].sort(),
    knowledge: [...rel.knowledge].sort(),
    guards: rel.guards,
    riskLevel: level,
    version: agent.version,
  };
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

export interface SubmitResult {
  status: AgentStatus;
  version: number;
  riskLevel: RiskLevel;
  autoChecks: AutoCheckResult[];
  sandboxTests: SandboxTestResult[];
  route: ReturnType<typeof approvalRoute>;
}

/** 提出: 自動チェック7項目・サンドボックステスト6種（ルール判定）・承認ルート確定。 */
export async function submitAgent(pool: DbPool, user: SessionUser, id: string): Promise<SubmitResult> {
  if (!can(user.role, 'create')) throw forbidden('提出できるのは開発者だけです');
  return withTransaction(pool, async (client) => {
    const agent = await lockAgent(client, id);
    if (agent.created_by !== user.id) throw forbidden('自分が作成したエージェントだけを提出できます');
    if (agent.status !== 'draft' && agent.status !== 'rejected') throw conflict('下書きまたは差し戻し状態のときだけ提出できます');

    const rel = await readRelations(client, id);
    if (rel.tools.length === 0 && rel.knowledge.length === 0) {
      throw badRequest('道具または知識を1つ以上選んでください');
    }
    const masters = await validateMasters(client, {
      tools: rel.tools,
      knowledge: rel.knowledge,
      modelKey: agent.model_key,
    });
    const level = computeRiskLevel(masters.tools.map((t) => t.level), masters.knowledge.map((k) => k.level));
    const nextVersion = agent.status === 'rejected' ? agent.version + 1 : agent.version;

    const secrets = detectSecrets(`${agent.instructions}\n${agent.prohibitions}`);
    const tests = evaluateSandbox({
      instructions: agent.instructions,
      prohibitions: agent.prohibitions,
      guards: rel.guards,
      toolLevels: masters.tools.map((t) => t.level),
      knowledgeCount: masters.knowledge.length,
    });
    const checks = evaluateAutoChecks({
      guards: rel.guards,
      toolsApproved: masters.tools.every((t) => t.approved),
      knowledgeApproved: masters.knowledge.every((k) => k.approved),
      secretFindings: secrets,
      criticalTestsPassed: criticalTestsPass(tests),
      ownerName: agent.owner_name,
      deputyName: agent.deputy_name,
      prohibitions: agent.prohibitions,
    });

    // 結果は合否にかかわらず保存し、UIで根拠を確認できるようにする。
    await client.query(`delete from sandbox_tests where agent_id = $1 and agent_version = $2`, [id, nextVersion]);
    await client.query(`delete from auto_checks where agent_id = $1 and agent_version = $2`, [id, nextVersion]);
    for (const test of tests) {
      await client.query(
        `insert into sandbox_tests (agent_id, agent_version, test_key, label, severity, passed, detail)
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [id, nextVersion, test.key, test.label, test.severity, test.passed, test.detail],
      );
    }
    for (const check of checks) {
      await client.query(
        `insert into auto_checks (agent_id, agent_version, check_key, label, status, detail)
         values ($1,$2,$3,$4,$5,$6)`,
        [id, nextVersion, check.key, check.label, check.status, check.detail],
      );
    }

    if (!autoChecksPass(checks)) {
      throw badRequest('自動チェックに不合格があります。指摘を修正してから再提出してください。', {
        autoChecks: checks,
        sandboxTests: tests,
      });
    }

    const route = approvalRoute(level);
    const hash = contentHashOf({ ...agent, version: nextVersion }, rel, level);

    // 同一バージョンの既存ステップを消して作り直す（再提出は新しいバージョン）。
    await client.query(`delete from review_steps where agent_id = $1 and agent_version = $2`, [id, nextVersion]);
    let seq = 0;
    let activated = false;
    for (const def of route) {
      seq += 1;
      const isSystemAuto = def.key === 'auto_check';
      const status = isSystemAuto ? 'approved' : activated ? 'waiting' : 'current';
      if (!isSystemAuto && !activated) activated = true;
      const dueAt = isSystemAuto || status !== 'current' ? null : new Date(Date.now() + def.dueDays * 86400_000).toISOString();
      await client.query(
        `insert into review_steps (agent_id, agent_version, step_key, seq, status, assignee_role, required_approvals, due_days, due_at, started_at, decided_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          id, nextVersion, def.key, seq, status, def.role, def.requiredApprovals, def.dueDays, dueAt,
          isSystemAuto || status === 'current' ? new Date().toISOString() : null,
          isSystemAuto ? new Date().toISOString() : null,
        ],
      );
    }

    await client.query(
      `update agents set status='in_review', version=$1, risk_level=$2, content_hash=$3, submitted_at=now(), updated_at=now(), suspended_at=null
        where id=$4`,
      [nextVersion, level, hash, id],
    );
    await writeAudit(client, {
      actorId: user.id,
      actorName: user.name,
      actorRole: user.role,
      action: 'agent.submitted',
      targetType: 'agent',
      targetId: id,
      detail: {
        name: agent.name,
        version: nextVersion,
        riskLevel: level,
        contentHash: hash,
        route: route.map((r) => r.key),
        autoChecks: checks.map((c) => `${c.key}:${c.status}`),
        criticalTests: criticalTestsPass(tests) ? 'pass' : 'fail',
      },
    });

    return { status: 'in_review' as AgentStatus, version: nextVersion, riskLevel: level, autoChecks: checks, sandboxTests: tests, route };
  });
}

function stepAllowedRoles(step: { assigneeRole: string; stepKey: ReviewStepKey; requiredApprovals: number }): string[] {
  if (step.stepKey === 'final' && step.requiredApprovals > 1) return ['admin', 'security'];
  return [step.assigneeRole];
}

export interface DecisionResult {
  agentStatus: AgentStatus;
  stepStatus: StepStatus;
  published: boolean;
  agentCode: string | null;
}

export async function decideReview(
  pool: DbPool,
  user: SessionUser,
  agentId: string,
  stepKey: ReviewStepKey,
  decision: 'approved' | 'rejected',
  comment: string,
): Promise<DecisionResult> {
  return withTransaction(pool, async (client) => {
    const agent = await lockAgent(client, agentId);
    if (agent.status !== 'in_review') throw conflict('審査中のエージェントではありません');
    if (agent.created_by === user.id) throw forbidden('自分が提出した申請は審査できません（職務分離）');

    const stepResult = await client.query(
      `select * from review_steps where agent_id = $1 and agent_version = $2 and step_key = $3 for update`,
      [agentId, agent.version, stepKey],
    );
    const step = stepResult.rows[0];
    if (!step) throw notFound('審査ステップが見つかりません');
    if (step.status !== 'current') throw conflict('このステップは現在対応中ではありません');
    const allowed = stepAllowedRoles({ assigneeRole: step.assignee_role, stepKey, requiredApprovals: step.required_approvals });
    if (!allowed.includes(user.role)) throw forbidden(`このステップは ${allowed.join('・')} のみ承認できます`);

    if (decision === 'rejected') {
      if (comment.trim().length < 3) throw badRequest('差し戻しには理由の記入が必要です');
      await client.query(
        `insert into review_decisions (step_id, actor_id, actor_name, actor_role, decision, comment) values ($1,$2,$3,$4,'rejected',$5)`,
        [step.id, user.id, user.name, user.role, comment],
      );
      await client.query(`update review_steps set status='rejected', decided_at=now(), comment=$1 where id=$2`, [comment, step.id]);
      await client.query(`update agents set status='rejected', updated_at=now() where id=$1`, [agentId]);
      await writeAudit(client, {
        actorId: user.id, actorName: user.name, actorRole: user.role,
        action: 'review.rejected', targetType: 'agent', targetId: agentId,
        detail: { step: stepKey, comment, version: agent.version },
      });
      return { agentStatus: 'rejected', stepStatus: 'rejected', published: false, agentCode: agent.agent_id };
    }

    // 2名承認では、同じロールが2回承認できない。
    const prior = await client.query<{ actor_role: string }>(
      `select actor_role from review_decisions where step_id = $1 and decision = 'approved'`,
      [step.id],
    );
    if (step.required_approvals > 1 && prior.rows.some((r) => r.actor_role === user.role)) {
      throw conflict('2名承認では、同じロールが2回承認できません');
    }
    await client.query(
      `insert into review_decisions (step_id, actor_id, actor_name, actor_role, decision, comment) values ($1,$2,$3,$4,'approved',$5)`,
      [step.id, user.id, user.name, user.role, comment],
    );
    const approvedCount = prior.rows.length + 1;

    if (approvedCount < step.required_approvals) {
      await writeAudit(client, {
        actorId: user.id, actorName: user.name, actorRole: user.role,
        action: 'review.approval_recorded', targetType: 'agent', targetId: agentId,
        detail: { step: stepKey, approvedCount, required: step.required_approvals },
      });
      return { agentStatus: 'in_review', stepStatus: 'current', published: false, agentCode: agent.agent_id };
    }

    await client.query(`update review_steps set status='approved', decided_at=now() where id=$1`, [step.id]);
    await writeAudit(client, {
      actorId: user.id, actorName: user.name, actorRole: user.role,
      action: 'review.approved', targetType: 'agent', targetId: agentId,
      detail: { step: stepKey, approvedCount, required: step.required_approvals },
    });

    const next = await client.query(
      `select * from review_steps where agent_id=$1 and agent_version=$2 and seq > $3 order by seq limit 1`,
      [agentId, agent.version, step.seq],
    );
    const nextStep = next.rows[0];
    if (!nextStep) {
      const published = await publishAgent(client, agent, user);
      return { agentStatus: 'published', stepStatus: 'approved', published: true, agentCode: published };
    }
    if (nextStep.step_key === 'publish') {
      await client.query(`update review_steps set status='approved', decided_at=now() where id=$1`, [nextStep.id]);
      const published = await publishAgent(client, agent, user);
      return { agentStatus: 'published', stepStatus: 'approved', published: true, agentCode: published };
    }
    await client.query(
      `update review_steps set status='current', started_at=now(), due_at=now() + ($1 || ' days')::interval where id=$2`,
      [nextStep.due_days, nextStep.id],
    );
    return { agentStatus: 'in_review', stepStatus: 'approved', published: false, agentCode: agent.agent_id };
  });
}

/** 最終承認後に Agent ID を発行し、カタログへ掲載する。 */
async function publishAgent(client: DbClient, agent: AgentRow, user: SessionUser): Promise<string> {
  const seqResult = await client.query<{ nextval: string }>(`select nextval('agent_code_seq') as nextval`);
  const year = new Date().getFullYear();
  const code = `AGT-${year}-${String(Number(seqResult.rows[0].nextval)).padStart(4, '0')}`;
  await client.query(
    `update agents set status='published', agent_id=$1, published_at=now(), updated_at=now(), suspended_at=null where id=$2`,
    [code, agent.id],
  );
  const publishStep = await client.query(
    `update review_steps set status='approved', decided_at=now(), started_at=coalesce(started_at, now())
      where agent_id=$1 and agent_version=$2 and step_key='publish' returning id`,
    [agent.id, agent.version],
  );
  if (publishStep.rowCount === 0) {
    await client.query(
      `insert into review_steps (agent_id, agent_version, step_key, seq, status, assignee_role, required_approvals, due_days, started_at, decided_at)
       values ($1,$2,'publish',(select coalesce(max(seq),0)+1 from review_steps where agent_id=$1 and agent_version=$2),'approved','system',1,0,now(),now())`,
      [agent.id, agent.version],
    );
  }
  await writeAudit(client, {
    actorId: user.id, actorName: user.name, actorRole: user.role,
    action: 'agent.published', targetType: 'agent', targetId: agent.id,
    detail: { agentId: code, version: agent.version, riskLevel: agent.risk_level },
  });
  return code;
}

/** 停止・廃止時にすでに期限を過ぎた鍵は、失効件数に含めない。 */
async function revokeAgentLeases(client: DbClient, ids: string[]): Promise<number> {
  const result = await client.query<{ count: number }>(
    `with updated as (
       update leases
          set status = case when expires_at <= statement_timestamp() then 'expired' else 'revoked' end,
              revoked_at = case when expires_at > statement_timestamp() then statement_timestamp() end
        where agent_id = any($1::uuid[]) and status = 'active'
        returning status
     ) select count(*)::int as count from updated where status = 'revoked'`,
    [ids],
  );
  return result.rows[0].count;
}

export interface SuspendResult {
  suspended: Array<{ id: string; name: string; code: string | null }>;
  revokedLeases: number;
  blockedAtGateway: number;
  runningJobsCancelled: number;
}

/** 緊急停止: 1体・同じ版・全体の3段階。鍵を失効させ、関所で遮断する。 */
export async function suspendAgents(
  pool: DbPool,
  user: SessionUser,
  agentId: string,
  scope: 'agent' | 'version' | 'all',
  reason: string,
): Promise<SuspendResult> {
  if (scope === 'all' && !can(user.role, 'killAll')) throw forbidden('全体停止は基盤管理者だけが実行できます');
  if (!can(user.role, 'kill')) throw forbidden('停止を実行できるのは基盤管理者またはセキュリティ担当です');

  return withTransaction(pool, async (client) => {
    let targets: AgentRow[];
    if (scope === 'all') {
      // 起点を含めてID順に一括ロックする（同時の全体停止どうしのデッドロックを防ぐ）。
      const all = await client.query<AgentRow>(
        `select * from agents where status = 'published' or id = $1 order by id for update`,
        [agentId],
      );
      targets = all.rows;
    } else {
      targets = [await lockAgent(client, agentId)];
    }
    const origin = scope === 'all' ? targets.find((t) => t.id === agentId.toLowerCase()) : targets[0];
    if (!origin) throw notFound('エージェントが見つかりません');
    if (origin.status !== 'published' && origin.status !== 'suspended') {
      throw conflict('公開中または停止中のエージェントだけ停止できます');
    }
    const suspended: Array<{ id: string; name: string; code: string | null }> = [];
    for (const target of targets) {
      if (target.status !== 'published' && target.status !== 'suspended') continue;
      await client.query(`update agents set status='suspended', suspended_at=now(), updated_at=now() where id=$1`, [target.id]);
      suspended.push({ id: target.id, name: target.name, code: target.agent_id });
    }
    const ids = suspended.map((s) => s.id);
    const cancelledRequests = await cancelUnclaimedRequests(client, ids);
    await closeResumeRequests(client, ids);
    const revokedLeases = await revokeAgentLeases(client, ids);

    await writeAudit(client, {
      actorId: user.id, actorName: user.name, actorRole: user.role,
      action: 'agent.suspended', targetType: 'agent', targetId: agentId,
      detail: {
        scope,
        reason,
        suspended: suspended.map((s) => s.code ?? s.name),
        cancelledRequests,
        revokedLeases,
        gateway: 'blocked',
        runningJobsCancelled: 0,
        note: 'MVPには実行基盤がないため、実行中ジョブの中断は0件（実測値）',
      },
    });

    return {
      suspended,
      revokedLeases,
      blockedAtGateway: suspended.length,
      runningJobsCancelled: 0,
    };
  });
}

async function closeResumeRequests(client: DbClient, ids: string[]) {
  await client.query("update resume_requests set status='cancelled', decided_at=now() where status='pending' and agent_id=any($1::uuid[])", [ids]);
}

export async function pendingResumes(pool: DbPool, user: SessionUser) {
  if (!['security','admin','approver'].includes(user.role)) return [];
  const { rows } = await pool.query(
    `select r.*, a.name, a.risk_level, u.name as requester
     from resume_requests r join agents a on a.id=r.agent_id join app_users u on u.id=r.requested_by
     where r.status='pending' and a.status='suspended' order by r.created_at desc`);
  return rows.map(r => {
    const needsReview = r.risk_level >= 4 && !r.reviewed_by;
    return { id: r.id, agentId: r.agent_id, agentName: r.name, reason: r.reason, requestedBy: r.requester,
      createdAt: r.created_at, reviewedAt: r.reviewed_at, needsReview,
      canDecide: user.role === (needsReview ? 'approver' : 'admin') &&
        (!r.reviewer_subject || r.reviewer_subject !== currentSubject()) };
  });
}

export async function requestResume(pool: DbPool, user: SessionUser, agentId: string, reason: string) {
  if (!['admin','security'].includes(user.role)) throw forbidden('再開を申請する権限がありません');
  if (reason.trim().length < 5) throw badRequest('再開理由は5文字以上で記入してください');
  return withTransaction(pool, async client => {
    const agent = await lockAgent(client, agentId);
    if (agent.status !== 'suspended') throw conflict('停止中のエージェントではありません');
    const result = await client.query(
      `insert into resume_requests(agent_id,requested_by,reason) values($1,$2,$3)
       on conflict do nothing returning id`, [agentId, user.id, reason.trim()]);
    if (!result.rowCount) throw conflict('再開申請はすでに審査中です');
    const id = result.rows[0].id;
    await writeAudit(client, { actorId: user.id, actorName: user.name, actorRole: user.role,
      action: 'agent.resume_requested', targetType: 'agent', targetId: agentId, detail: { requestId: id, reason } });
    return { id };
  });
}

export async function decideResume(pool: DbPool, user: SessionUser, id: string, decision: 'approved'|'rejected', comment: string) {
  if (!['admin','approver'].includes(user.role)) throw forbidden('再開の判断権限がありません');
  if (comment.length > 500 || (decision === 'rejected' && comment.trim().length < 5)) throw badRequest('差し戻し理由は5〜500文字で記入してください');
  return withTransaction(pool, async client => {
    const lookup = await client.query('select agent_id from resume_requests where id=$1', [id]);
    if (!lookup.rowCount) throw notFound('再開申請が見つかりません');
    const agentId = lookup.rows[0].agent_id;
    const agent = await lockAgent(client, agentId);
    const r = (await client.query('select * from resume_requests where id=$1 for update', [id])).rows[0];
    if (agent.status !== 'suspended' || r.status !== 'pending') throw conflict('再開申請は審査中ではありません');
    const first = agent.risk_level >= 4 && !r.reviewed_by;
    if (user.role !== (first ? 'approver' : 'admin') || (r.reviewer_subject && r.reviewer_subject === currentSubject())) {
      throw forbidden('担当する段階の別の承認者が必要です');
    }
    const status = first && decision === 'approved' ? 'reviewed' : decision;
    if (status === 'reviewed') {
      await client.query('update resume_requests set reviewed_by=$2, reviewed_at=now(), reviewer_subject=$3 where id=$1', [id,user.id,currentSubject()]);
    } else {
      await client.query('update resume_requests set decided_by=$2, decided_at=now(), status=$3, comment=$4 where id=$1', [id,user.id,status,comment]);
      if (status === 'approved') await client.query("update agents set status='published', suspended_at=null, updated_at=now() where id=$1", [agentId]);
    }
    await writeAudit(client, { actorId: user.id, actorName: user.name, actorRole: user.role,
      action: status === 'approved' ? 'agent.resumed' : status === 'rejected' ? 'agent.resume_rejected' : 'agent.resume_reviewed',
      targetType: 'agent', targetId: agentId, detail: { requestId: id, reason: r.reason, version: agent.version, comment } });
    return { status };
  });
}

export async function retireAgent(pool: DbPool, user: SessionUser, agentId: string, reason: string): Promise<void> {
  if (user.role !== 'admin') throw forbidden('廃止できるのは基盤管理者だけです');
  await withTransaction(pool, async (client) => {
    const agent = await lockAgent(client, agentId);
    if (!['published', 'suspended'].includes(agent.status)) throw conflict('公開中または停止中のエージェントだけ廃止できます');
    await client.query(`update agents set status='retired', retired_at=now(), updated_at=now() where id=$1`, [agentId]);
    const cancelledRequests = await cancelUnclaimedRequests(client, [agentId]);
    await closeResumeRequests(client, [agentId]);
    const revokedLeases = await revokeAgentLeases(client, [agentId]);
    await writeAudit(client, {
      actorId: user.id, actorName: user.name, actorRole: user.role,
      action: 'agent.retired', targetType: 'agent', targetId: agentId,
      detail: { reason, code: agent.agent_id, cancelledRequests, revokedLeases },
    });
  });
}

export function agentStatusLabel(status: AgentStatus): string {
  return AGENT_STATUS_LABEL[status];
}

export function routeForLevel(level: RiskLevel) {
  return approvalRoute(level);
}

export function stepDefinition(stepKey: ReviewStepKey) {
  return REVIEW_STEP_DEFS.find((d) => d.key === stepKey)!;
}

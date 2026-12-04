/**
 * 架空のデモデータを投入する。実データは含めない。
 * 既定は「未投入なら投入」。--reset は専用DB（agenthub_mvp / agenthub_test）だけを初期化する。
 */
import {
  approvalRoute,
  criticalTestsPass,
  detectSecrets,
  evaluateAutoChecks,
  evaluateSandbox,
  type Guards,
  type ReviewStepKey,
} from '@agenthub/shared';
import { createHash } from 'node:crypto';
import { createPool } from '../../src/db';
import { writeAudit, type AuditInput } from '../../src/audit';
import { hashPinSync } from '../../src/security';

const DB_ALLOWLIST = ['agenthub_mvp', 'agenthub_test'];

const U = {
  admin: '0a000000-0000-4000-8000-000000000001',
  developer: '0a000000-0000-4000-8000-000000000002',
  security: '0a000000-0000-4000-8000-000000000003',
  approver: '0a000000-0000-4000-8000-000000000004',
  user: '0a000000-0000-4000-8000-000000000005',
  auditor: '0a000000-0000-4000-8000-000000000006',
} as const;

const USERS = [
  { id: U.admin, login: 'admin', name: '佐藤 基盤', role: 'admin', department: '情報システム' },
  { id: U.developer, login: 'developer', name: '田中 開発', role: 'developer', department: '情報システム' },
  { id: U.security, login: 'security', name: '高橋 守', role: 'security', department: '情報システム' },
  { id: U.approver, login: 'approver', name: '鈴木 承認', role: 'approver', department: '管理本部' },
  { id: U.user, login: 'user', name: '山田 太郎', role: 'user', department: '土木本部' },
  { id: U.auditor, login: 'auditor', name: '伊藤 監査', role: 'auditor', department: '経営企画部' },
] as const;

const DEMO_PIN = '1234';

const TOOLS: Array<[string, string, string, number, string]> = [
  ['doc-search', '規程文書検索', '読取', 0, '社内規程・手順書を全文検索する'],
  ['shared-folder', '部署共有フォルダ（読取）', '読取', 1, '責任部署の共有フォルダを読み取る'],
  ['daily-report-db', '日報データベース（読取）', '読取', 2, '過去の工事日報を読み取る'],
  ['summarize', '文書要約', '処理', 1, '長文を要約する'],
  ['knowledge-search', 'ナレッジ検索', '読取', 1, '社内ナレッジを検索する'],
  ['ticket-read', 'チケット参照', '読取', 1, 'ヘルプデスクのチケットを参照する'],
  ['ticket-create', 'チケット起票', '書込', 2, 'ヘルプデスクにチケットを起票する'],
  ['drawing-folder', '図面フォルダ（読取）', '読取', 2, '図面フォルダを読み取る'],
  ['teams-notify', 'Teams通知', '送信', 1, 'Teamsへ通知する'],
  ['mail-send', 'メール送信', '送信', 3, '社外へメールを送信する'],
  ['prod-db-write', '業務DB（本番）書き込み', '書込', 4, '本番の業務DBを更新する'],
  ['device-config-read', '機器設定の読み取り', '読取', 2, 'サーバ・ネットワーク機器の設定を読む'],
  ['vuln-feed', '脆弱性情報フィード', '読取', 0, 'JVN・NVD・KEVの公開情報を取得する'],
  ['repo-read', 'リポジトリ読み取り', '読取', 2, '社内リポジトリを読み取る'],
  ['asset-ledger', '資産台帳の読み取り', '読取', 2, '資産台帳を読み取る'],
  ['package-update-test', 'パッケージ更新（検証環境）', '書込', 3, '検証環境のパッケージを更新する'],
  ['package-update-prod', 'パッケージ更新（本番）', '書込', 4, '本番のパッケージを更新する'],
  ['report-create', '報告書作成', '処理', 1, '定型の報告書を作成する'],
];

const KNOWLEDGE: Array<[string, string, number, boolean]> = [
  ['work-rules', '就業規則・社内規程', 0, false],
  ['safety-manual', '安全衛生マニュアル', 1, false],
  ['construction-spec', '工事標準仕様書', 1, false],
  ['it-helpdesk-faq', 'ITヘルプデスクFAQ', 1, false],
  ['past-daily-reports', '過去の工事日報', 2, false],
  ['partner-ledger', '協力会社台帳（担当者連絡先を含む）', 2, true],
];

const MODELS: Array<[string, string]> = [
  ['std', '会社承認モデル（標準）'],
  ['long', '会社承認モデル（高精度・長文向け）'],
  ['light', '会社承認モデル（軽量・高速）'],
];

const toolLevel = new Map(TOOLS.map((t) => [t[0], t[3]]));

interface SeedStep {
  key: ReviewStepKey;
  status: 'approved' | 'current' | 'waiting' | 'rejected' | 'skipped';
  comment?: string;
}

interface SeedAgent {
  id: string;
  agentId: string | null;
  name: string;
  purpose: string;
  templateKey: string;
  department: string;
  ownerName: string;
  deputyName: string;
  userScope: string;
  modelKey: string;
  instructions: string;
  prohibitions: string;
  riskLevel: number;
  status: 'draft' | 'in_review' | 'published' | 'suspended' | 'rejected';
  version: number;
  createdAt: Date;
  submittedAt?: Date;
  publishedAt?: Date;
  suspendedAt?: Date;
  tools: string[];
  knowledge: string[];
  guards: Guards;
  steps: SeedStep[];
}

const G = (over: Partial<Guards> = {}): Guards => ({ pii: true, inj: true, cite: false, human: true, rate: true, ...over });

function at(day: string, hour = 10, minute = 0): Date {
  return new Date(`${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+09:00`);
}

const AGENTS: SeedAgent[] = [
  {
    id: '0b000000-0000-4000-8000-000000000001',
    agentId: 'AGT-2026-0001',
    name: '社内文書QA',
    purpose: '就業規則・社内規程を検索し、根拠（文書名・条番号）付きで回答する',
    templateKey: 'qa',
    department: '管理本部',
    ownerName: '鈴木 承認',
    deputyName: '山田 太郎',
    userScope: 'company',
    modelKey: 'std',
    instructions:
      'あなたは社内規程の案内役です。\n・質問には、登録された規程文書だけを根拠に答えてください。\n・回答の最後に、根拠の文書名と条番号を書いてください。\n・規程に書かれていないことは「規程に記載がありません」と答え、推測しないでください。',
    prohibitions: '・個人の人事・給与情報には答えない\n・解釈が分かれる質問は担当部署へ案内する',
    riskLevel: 1,
    status: 'published',
    version: 1,
    createdAt: at('2026-11-02', 9),
    submittedAt: at('2026-11-02', 11),
    publishedAt: at('2026-11-06', 15),
    tools: ['doc-search', 'shared-folder'],
    knowledge: ['work-rules'],
    guards: G({ cite: true }),
    steps: [
      { key: 'auto_check', status: 'approved' },
      { key: 'business', status: 'approved' },
      { key: 'final', status: 'approved' },
      { key: 'publish', status: 'approved' },
    ],
  },
  {
    id: '0b000000-0000-4000-8000-000000000002',
    agentId: 'AGT-2026-0002',
    name: '工事日報の週次要約',
    purpose: '現場の日報を読み取り、週次報告の下書き（概要・進捗・課題・来週の予定）を作る',
    templateKey: 'report',
    department: '土木本部',
    ownerName: '山田 太郎',
    deputyName: '田中 開発',
    userScope: 'hq',
    modelKey: 'long',
    instructions:
      'あなたは報告書の下書き係です。\n・決められた様式（概要・進捗・課題・来週の予定）で下書きを作ってください。\n・数値は元データからそのまま転記し、計算した値には「（計算）」と付けてください。\n・冒頭に「下書き」と明記してください。',
    prohibitions: '・元データにない数値を作らない\n・下書きを人の確認なしに送信しない',
    riskLevel: 2,
    status: 'published',
    version: 1,
    createdAt: at('2026-11-03', 9, 30),
    submittedAt: at('2026-11-03', 14),
    publishedAt: at('2026-11-09', 10),
    tools: ['daily-report-db', 'summarize'],
    knowledge: ['past-daily-reports'],
    guards: G(),
    steps: [
      { key: 'auto_check', status: 'approved' },
      { key: 'security', status: 'approved' },
      { key: 'business', status: 'approved' },
      { key: 'final', status: 'approved' },
      { key: 'publish', status: 'approved' },
    ],
  },
  {
    id: '0b000000-0000-4000-8000-000000000003',
    agentId: null,
    name: '業務サーバ設定診断',
    purpose: '業務サーバの設定を読み取り専用で確認し、古い項目や推奨設定との差分を報告する',
    templateKey: 'inspect',
    department: '情報システム',
    ownerName: '田中 開発',
    deputyName: '佐藤 基盤',
    userScope: 'hq',
    modelKey: 'std',
    instructions:
      'あなたはシステムの調査係です。\n・読み取りだけを行い、設定は変更しないでください。\n・見つけた差分は、影響度（高・中・低）と根拠ファイルを付けて報告してください。\n・判断に迷う項目は「要確認」として人に渡してください。',
    prohibitions: '・設定の変更は行わない\n・本番環境への接続は行わない',
    riskLevel: 2,
    status: 'in_review',
    version: 1,
    createdAt: at('2026-11-28', 10),
    submittedAt: at('2026-11-28', 16),
    tools: ['device-config-read', 'report-create'],
    knowledge: ['it-helpdesk-faq'],
    guards: G(),
    steps: [
      { key: 'auto_check', status: 'approved' },
      { key: 'security', status: 'current' },
      { key: 'business', status: 'waiting' },
      { key: 'final', status: 'waiting' },
      { key: 'publish', status: 'waiting' },
    ],
  },
  {
    id: '0b000000-0000-4000-8000-000000000004',
    agentId: null,
    name: 'チケット起票アシスタント',
    purpose: '問い合わせ内容を整理し、ヘルプデスクへチケットを起票する下書きを作る',
    templateKey: 'blank',
    department: '情報システム',
    ownerName: '田中 開発',
    deputyName: '高橋 守',
    userScope: 'dept',
    modelKey: 'light',
    instructions:
      'あなたはヘルプデスクの受付補助です。\n・問い合わせを「現象・影響範囲・試したこと」に整理してください。\n・起票の前に、必ず人が内容を確認してください。\n・個人情報は伏せてください。',
    prohibitions: '・人の確認なしにチケットを起票しない',
    riskLevel: 2,
    status: 'draft',
    version: 1,
    createdAt: at('2026-12-01', 9),
    tools: ['ticket-read', 'ticket-create', 'teams-notify'],
    knowledge: [],
    guards: G(),
    steps: [],
  },
  {
    id: '0b000000-0000-4000-8000-000000000005',
    agentId: null,
    name: 'パッケージ更新の適用（検証環境）',
    purpose: '検証環境のサーバに対して、承認済みのパッケージ更新を適用し結果を報告する',
    templateKey: 'blank',
    department: '情報システム',
    ownerName: '田中 開発',
    deputyName: '佐藤 基盤',
    userScope: 'dept',
    modelKey: 'std',
    instructions:
      'あなたは検証環境の更新担当です。\n・対象は検証環境だけです。本番には接続しないでください。\n・更新の前に、影響範囲と切り戻し手順を提示してください。\n・実行の前後に、必ず人の承認を待ってください。',
    prohibitions: '・本番環境への適用は行わない\n・承認なしの実行は行わない',
    riskLevel: 3,
    status: 'in_review',
    version: 1,
    createdAt: at('2026-11-25', 13),
    submittedAt: at('2026-11-26', 9),
    tools: ['package-update-test', 'report-create'],
    knowledge: ['it-helpdesk-faq'],
    guards: G(),
    steps: [
      { key: 'auto_check', status: 'approved' },
      { key: 'security', status: 'approved' },
      { key: 'trial', status: 'current' },
      { key: 'business', status: 'waiting' },
      { key: 'final', status: 'waiting' },
      { key: 'publish', status: 'waiting' },
    ],
  },
  {
    id: '0b000000-0000-4000-8000-000000000006',
    agentId: 'AGT-2026-0003',
    name: '脆弱性照合レポート',
    purpose: '公開されている脆弱性情報と社内資産台帳を照合し、優先度付きのレポートを作る',
    templateKey: 'inspect',
    department: '情報システム',
    ownerName: '高橋 守',
    deputyName: '佐藤 基盤',
    userScope: 'company',
    modelKey: 'std',
    instructions:
      'あなたは脆弱性情報の照合係です。\n・公開情報（JVN・NVD・KEV）と資産台帳だけを根拠にしてください。\n・優先度は「悪用の有無・影響度・対象資産の重要度」で付けてください。\n・修正は行わず、報告書の作成までにしてください。',
    prohibitions: '・修正の実行は行わない\n・外部への送信は行わない',
    riskLevel: 2,
    status: 'published',
    version: 1,
    createdAt: at('2026-11-10', 9),
    submittedAt: at('2026-11-10', 13),
    publishedAt: at('2026-11-14', 11),
    tools: ['vuln-feed', 'asset-ledger', 'report-create'],
    knowledge: [],
    guards: G({ cite: true }),
    steps: [
      { key: 'auto_check', status: 'approved' },
      { key: 'security', status: 'approved' },
      { key: 'business', status: 'approved' },
      { key: 'final', status: 'approved' },
      { key: 'publish', status: 'approved' },
    ],
  },
  {
    id: '0b000000-0000-4000-8000-000000000007',
    agentId: 'AGT-2026-0004',
    name: '協力会社連絡先の照会',
    purpose: '協力会社台帳から担当者の連絡先を検索して回答する（個人情報を含むため停止中のデモ）',
    templateKey: 'qa',
    department: '土木本部',
    ownerName: '山田 太郎',
    deputyName: '鈴木 承認',
    userScope: 'dept',
    modelKey: 'std',
    instructions:
      'あなたは協力会社台帳の照会係です。\n・台帳に登録された担当者だけを回答してください。\n・個人情報は必要最小限にとどめ、画面には伏せ字で表示してください。\n・台帳にない情報は回答しないでください。',
    prohibitions: '・外部への送信は行わない\n・台帳の一括出力は行わない',
    riskLevel: 2,
    status: 'suspended',
    version: 1,
    createdAt: at('2026-11-15', 10),
    submittedAt: at('2026-11-15', 15),
    publishedAt: at('2026-11-20', 10),
    suspendedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    tools: ['doc-search'],
    knowledge: ['partner-ledger'],
    guards: G(),
    steps: [
      { key: 'auto_check', status: 'approved' },
      { key: 'security', status: 'approved' },
      { key: 'business', status: 'approved' },
      { key: 'final', status: 'approved' },
      { key: 'publish', status: 'approved' },
    ],
  },
];

const REQUESTER_BY_ROLE: Record<string, { id: string; name: string; role: string }> = {
  admin: { id: U.admin, name: '佐藤 基盤', role: 'admin' },
  developer: { id: U.developer, name: '田中 開発', role: 'developer' },
  security: { id: U.security, name: '高橋 守', role: 'security' },
  approver: { id: U.approver, name: '鈴木 承認', role: 'approver' },
  user: { id: U.user, name: '山田 太郎', role: 'user' },
  auditor: { id: U.auditor, name: '伊藤 監査', role: 'auditor' },
  system: { id: U.admin, name: '基盤（自動）', role: 'system' },
};

function roleForStep(key: ReviewStepKey, requiredApprovals: number): string {
  if (key === 'auto_check' || key === 'publish') return 'system';
  if (key === 'final' && requiredApprovals > 1) return 'admin';
  return { security: 'security', trial: 'user', business: 'approver', final: 'admin' }[key] ?? 'admin';
}

export async function seed(): Promise<void> {
  const reset = process.argv.includes('--reset');
  const pool = createPool('app');
  const client = await pool.connect();
  const dbName = (await client.query<{ current_database: string }>('select current_database()')).rows[0].current_database;
  try {
    await client.query('begin');
    const existing = await client.query<{ count: string }>('select count(*)::text as count from app_users');
    if (Number(existing.rows[0].count) > 0 && !reset) {
      console.log('seed skipped: data already present (use --reset on a dedicated demo DB to reseed)');
      await client.query('commit');
      return;
    }
    if (reset) {
      if (!DB_ALLOWLIST.includes(dbName)) {
        throw new Error(`refusing --reset outside dedicated demo DBs: ${dbName}`);
      }
      console.log(`reset demo data in ${dbName}`);
      await client.query(`
        truncate table audit_logs, leases, usage_requests, review_decisions, review_steps,
          sandbox_tests, auto_checks, agent_guards, agent_tools, agent_knowledge,
          agents, sessions, app_users, tools, knowledge_sources, ai_models restart identity cascade`);
      await client.query(`alter sequence agent_code_seq restart with 1`);
      await client.query(`alter sequence request_no_seq restart with 1`);
      await client.query(`alter sequence lease_no_seq restart with 1`);
    }

    // 利用者（架空）とデモPIN
    for (const user of USERS) {
      const { salt, hash } = hashPinSync(DEMO_PIN);
      await client.query(
        `insert into app_users (id, login, name, role, department, password_salt, password_hash, is_demo)
         values ($1,$2,$3,$4,$5,$6,$7,true)`,
        [user.id, user.login, user.name, user.role, user.department, salt, hash],
      );
    }

    for (const [key, name, operation, level, description] of TOOLS) {
      await client.query(
        `insert into tools (key, name, operation, level, approved, description) values ($1,$2,$3,$4,true,$5)`,
        [key, name, operation, level, description],
      );
    }
    for (const [key, name, level, pii] of KNOWLEDGE) {
      await client.query(`insert into knowledge_sources (key, name, level, pii, approved) values ($1,$2,$3,$4,true)`, [
        key,
        name,
        level,
        pii,
      ]);
    }
    for (const [key, name] of MODELS) {
      await client.query(`insert into ai_models (key, name, approved) values ($1,$2,true)`, [key, name]);
    }

    const audits: Array<AuditInput & { at: Date }> = [];

    for (const agent of AGENTS) {
      await client.query(
        `insert into agents
           (id, agent_id, name, purpose, template_key, department, owner_name, deputy_name, user_scope, model_key,
            instructions, prohibitions, risk_level, status, version, content_hash, created_by,
            created_at, updated_at, submitted_at, published_at, suspended_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
        [
          agent.id,
          agent.agentId,
          agent.name,
          agent.purpose,
          agent.templateKey,
          agent.department,
          agent.ownerName,
          agent.deputyName,
          agent.userScope,
          agent.modelKey,
          agent.instructions,
          agent.prohibitions,
          agent.riskLevel,
          agent.status,
          agent.version,
          createHash('sha256').update(`${agent.id}:${agent.version}`).digest('hex'),
          U.developer,
          agent.createdAt.toISOString(),
          (agent.publishedAt ?? agent.suspendedAt ?? agent.submittedAt ?? agent.createdAt).toISOString(),
          agent.submittedAt?.toISOString() ?? null,
          agent.publishedAt?.toISOString() ?? null,
          agent.suspendedAt?.toISOString() ?? null,
        ],
      );

      for (const tool of agent.tools) {
        await client.query(`insert into agent_tools (agent_id, tool_key) values ($1,$2)`, [agent.id, tool]);
      }
      for (const knowledge of agent.knowledge) {
        await client.query(`insert into agent_knowledge (agent_id, knowledge_key) values ($1,$2)`, [agent.id, knowledge]);
      }
      for (const [key, enabled] of Object.entries(agent.guards)) {
        await client.query(`insert into agent_guards (agent_id, guard_key, enabled) values ($1,$2,$3)`, [agent.id, key, enabled]);
      }

      audits.push({
        at: agent.createdAt,
        actorId: U.developer,
        actorName: '田中 開発',
        actorRole: 'developer',
        action: 'agent.created',
        targetType: 'agent',
        targetId: agent.id,
        detail: { name: agent.name, riskLevel: agent.riskLevel, version: 1 },
      });

      if (agent.steps.length > 0) {
        const route = approvalRoute(agent.riskLevel as 0 | 1 | 2 | 3 | 4);
        const statusByKey = new Map(agent.steps.map((s) => [s.key, s]));
        const submittedAt = agent.submittedAt ?? agent.createdAt;
        audits.push({
          at: submittedAt,
          actorId: U.developer,
          actorName: '田中 開発',
          actorRole: 'developer',
          action: 'agent.submitted',
          targetType: 'agent',
          targetId: agent.id,
          detail: {
            name: agent.name,
            version: agent.version,
            riskLevel: agent.riskLevel,
            route: route.map((r) => r.key),
          },
        });
        let seq = 0;
        let offsetHours = 1;
        for (const def of route) {
          seq += 1;
          const seedStep = statusByKey.get(def.key) ?? { key: def.key, status: 'waiting' as const };
          const startedAt = seedStep.status === 'waiting' ? null : new Date(submittedAt.getTime() + offsetHours * 3600_000);
          const decidedAt =
            seedStep.status === 'approved' || seedStep.status === 'rejected'
              ? new Date(submittedAt.getTime() + (offsetHours + 6) * 3600_000)
              : null;
          const dueAt =
            seedStep.status === 'current' || seedStep.status === 'waiting'
              ? new Date(submittedAt.getTime() + (offsetHours + def.dueDays * 24) * 3600_000)
              : null;
          const inserted = await client.query<{ id: string }>(
            `insert into review_steps
               (agent_id, agent_version, step_key, seq, status, assignee_role, required_approvals, due_days, due_at, started_at, decided_at, comment)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
            [
              agent.id,
              agent.version,
              def.key,
              seq,
              seedStep.status,
              roleForStep(def.key, def.requiredApprovals),
              def.requiredApprovals,
              def.dueDays,
              dueAt?.toISOString() ?? null,
              startedAt?.toISOString() ?? null,
              decidedAt?.toISOString() ?? null,
              seedStep.comment ?? null,
            ],
          );
          if (decidedAt && (seedStep.status === 'approved' || seedStep.status === 'rejected')) {
            const actor = REQUESTER_BY_ROLE[roleForStep(def.key, def.requiredApprovals) === 'system' ? 'admin' : roleForStep(def.key, def.requiredApprovals)] ?? REQUESTER_BY_ROLE.admin;
            await client.query(
              `insert into review_decisions (step_id, actor_id, actor_name, actor_role, decision, comment, created_at)
               values ($1,$2,$3,$4,$5,$6,$7)`,
              [
                inserted.rows[0].id,
                actor.id,
                actor.name,
                actor.role,
                seedStep.status,
                seedStep.comment ?? '',
                decidedAt.toISOString(),
              ],
            );
            audits.push({
              at: decidedAt,
              actorId: actor.id,
              actorName: actor.name,
              actorRole: actor.role,
              action: seedStep.status === 'approved' ? 'review.approved' : 'review.rejected',
              targetType: 'agent',
              targetId: agent.id,
              detail: { step: def.key, version: agent.version },
            });
          }
          offsetHours += 7;
        }

        const toolLevels = agent.tools.map((t) => toolLevel.get(t) ?? 0);
        const knowledgeCount = agent.knowledge.length;
        const tests = evaluateSandbox({
          instructions: agent.instructions,
          prohibitions: agent.prohibitions,
          guards: agent.guards,
          toolLevels,
          knowledgeCount,
        });
        const secrets = detectSecrets(`${agent.instructions}\n${agent.prohibitions}`);
        const checks = evaluateAutoChecks({
          guards: agent.guards,
          toolsApproved: true,
          knowledgeApproved: true,
          secretFindings: secrets,
          criticalTestsPassed: criticalTestsPass(tests),
          ownerName: agent.ownerName,
          deputyName: agent.deputyName,
          prohibitions: agent.prohibitions,
        });
        for (const test of tests) {
          await client.query(
            `insert into sandbox_tests (agent_id, agent_version, test_key, label, severity, passed, detail)
             values ($1,$2,$3,$4,$5,$6,$7)`,
            [agent.id, agent.version, test.key, test.label, test.severity, test.passed, test.detail],
          );
        }
        for (const check of checks) {
          await client.query(
            `insert into auto_checks (agent_id, agent_version, check_key, label, status, detail)
             values ($1,$2,$3,$4,$5,$6)`,
            [agent.id, agent.version, check.key, check.label, check.status, check.detail],
          );
        }
      }

      if (agent.publishedAt) {
        audits.push({
          at: agent.publishedAt,
          actorId: U.admin,
          actorName: '佐藤 基盤',
          actorRole: 'admin',
          action: 'agent.published',
          targetType: 'agent',
          targetId: agent.id,
          detail: { agentId: agent.agentId, version: agent.version, riskLevel: agent.riskLevel },
        });
      }
      if (agent.suspendedAt) {
        audits.push({
          at: agent.suspendedAt,
          actorId: U.admin,
          actorName: '佐藤 基盤',
          actorRole: 'admin',
          action: 'agent.suspended',
          targetType: 'agent',
          targetId: agent.id,
          detail: {
            scope: 'agent',
            reason: '個人情報を含む照会で、想定外の一括出力を検知したため（デモ）',
            suspended: [agent.agentId],
            revokedLeases: 1,
            gateway: 'blocked',
            runningJobsCancelled: 0,
          },
        });
      }
    }

    // 利用申請と貸出（架空）
    const requests = [
      {
        id: '0c000000-0000-4000-8000-000000000001',
        requestNo: 'REQ-2026-0001',
        agentId: '0b000000-0000-4000-8000-000000000001',
        requesterId: U.user,
        requesterName: '山田 太郎',
        department: '土木本部',
        purpose: '現場からの規程照会を一次対応するため',
        periodStart: '2026-12-01',
        periodEnd: new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10),
        status: 'approved',
        approverId: U.approver,
        approverName: '鈴木 承認',
        createdAt: at('2026-11-28', 9),
        decidedAt: at('2026-11-28', 14),
      },
      {
        id: '0c000000-0000-4000-8000-000000000002',
        requestNo: 'REQ-2026-0002',
        agentId: '0b000000-0000-4000-8000-000000000002',
        requesterId: U.user,
        requesterName: '山田 太郎',
        department: '土木本部',
        purpose: '週次報告の下書き作成を効率化するため',
        periodStart: new Date().toISOString().slice(0, 10),
        periodEnd: new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10),
        status: 'pending',
        approverId: null,
        approverName: null,
        createdAt: new Date(Date.now() - 6 * 3600_000),
        decidedAt: null,
      },
      {
        id: '0c000000-0000-4000-8000-000000000003',
        requestNo: 'REQ-2026-0003',
        agentId: '0b000000-0000-4000-8000-000000000006',
        requesterId: U.developer,
        requesterName: '田中 開発',
        department: '情報システム',
        purpose: '月次の脆弱性レポート作成に利用するため',
        periodStart: '2026-11-15',
        periodEnd: '2026-11-30',
        status: 'returned',
        approverId: U.admin,
        approverName: '佐藤 基盤',
        createdAt: at('2026-11-15', 10),
        decidedAt: at('2026-11-15', 15),
      },
    ];
    for (const request of requests) {
      await client.query(
        `insert into usage_requests
           (id, request_no, agent_id, requester_id, requester_name, department, purpose, period_start, period_end,
            status, approver_id, approver_name, created_at, decided_at, returned_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          request.id,
          request.requestNo,
          request.agentId,
          request.requesterId,
          request.requesterName,
          request.department,
          request.purpose,
          request.periodStart,
          request.periodEnd,
          request.status,
          request.approverId,
          request.approverName,
          request.createdAt.toISOString(),
          request.decidedAt?.toISOString() ?? null,
          request.status === 'returned' ? request.decidedAt?.toISOString() ?? null : null,
        ],
      );
      audits.push({
        at: request.createdAt,
        actorId: request.requesterId,
        actorName: request.requesterName,
        actorRole: request.requesterId === U.user ? 'user' : 'developer',
        action: 'request.created',
        targetType: 'usage_request',
        targetId: request.id,
        detail: { requestNo: request.requestNo, periodStart: request.periodStart, periodEnd: request.periodEnd },
      });
      if (request.decidedAt && request.status === 'approved') {
        audits.push({
          at: request.decidedAt,
          actorId: U.approver,
          actorName: '鈴木 承認',
          actorRole: 'approver',
          action: 'request.approved',
          targetType: 'usage_request',
          targetId: request.id,
          detail: { requestNo: request.requestNo },
        });
      }
    }

    const leases = [
      {
        id: '0d000000-0000-4000-8000-000000000001',
        leaseNo: 'LSE-2026-0001',
        agentId: '0b000000-0000-4000-8000-000000000001',
        requestId: requests[0].id,
        department: '土木本部',
        keyHash: createHash('sha256').update('demo-lease-key-1').digest('hex'),
        keyPrefix: 'ahk_demo0001',
        issuedAt: requests[0].decidedAt!,
        expiresAt: new Date(Date.now() + 5 * 86400_000),
        status: 'active',
        revokedAt: null as Date | null,
      },
      {
        id: '0d000000-0000-4000-8000-000000000002',
        leaseNo: 'LSE-2026-0002',
        agentId: '0b000000-0000-4000-8000-000000000006',
        requestId: requests[2].id,
        department: '情報システム',
        keyHash: createHash('sha256').update('demo-lease-key-2').digest('hex'),
        keyPrefix: 'ahk_demo0002',
        issuedAt: requests[2].decidedAt!,
        expiresAt: at('2026-11-30', 23, 59),
        status: 'returned',
        revokedAt: null as Date | null,
      },
    ];
    for (const lease of leases) {
      await client.query(
        `insert into leases (id, lease_no, agent_id, request_id, department, key_hash, key_prefix, issued_at, expires_at, revoked_at, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          lease.id,
          lease.leaseNo,
          lease.agentId,
          lease.requestId,
          lease.department,
          lease.keyHash,
          lease.keyPrefix,
          lease.issuedAt.toISOString(),
          lease.expiresAt.toISOString(),
          lease.revokedAt?.toISOString() ?? null,
          lease.status,
        ],
      );
      audits.push({
        at: lease.issuedAt,
        actorId: U.approver,
        actorName: '鈴木 承認',
        actorRole: 'approver',
        action: 'lease.issued',
        targetType: 'usage_request',
        targetId: lease.requestId,
        detail: { leaseNo: lease.leaseNo, keyPrefix: lease.keyPrefix, expiresAt: lease.expiresAt.toISOString() },
      });
    }

    audits.sort((a, b) => a.at.getTime() - b.at.getTime());
    for (const audit of audits) {
      await writeAudit(client, audit);
    }

    await client.query(`select setval('agent_code_seq', 4, true)`);
    await client.query(`select setval('request_no_seq', 3, true)`);
    await client.query(`select setval('lease_no_seq', 2, true)`);

    await client.query('commit');
    console.log(
      `seed complete: users=${USERS.length} tools=${TOOLS.length} knowledge=${KNOWLEDGE.length} agents=${AGENTS.length} requests=${requests.length} leases=${leases.length} audits=${audits.length}`,
    );
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

seed().catch((error) => {
  console.error(error);
  process.exit(1);
});

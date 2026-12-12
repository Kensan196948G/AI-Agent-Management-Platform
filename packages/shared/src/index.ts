/**
 * Agent Hub MVP 共有契約。
 * API・WebUI・テストが同じ語彙と判定ロジックを参照するための単一の情報源。
 * ここを変更した場合は docs/api.md / docs/db.md とテストを同時に更新する。
 */
import { z } from 'zod';

/* ------------------------------------------------------------------ *
 * 役割
 * ------------------------------------------------------------------ */
export const ROLES = ['admin', 'developer', 'approver', 'security', 'auditor', 'user'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  admin: '基盤管理者',
  developer: 'エージェント開発者',
  approver: '承認者',
  security: 'セキュリティ担当',
  auditor: '監査担当',
  user: '利用者',
};

export const ROLE_DESCRIPTION: Record<Role, string> = {
  admin: '基盤の運用、登録の最終承認、ポリシー適用、緊急停止の実行',
  developer: '工房で作成・テスト・提出、版の更新（自分の申請は審査できない）',
  approver: '業務部門としての承認（登録・利用申請）',
  security: '登録時のセキュリティ審査（L2以上）、L4の最終承認の2人目',
  auditor: '記録の閲覧・証跡の出力のみ（変更はできない）',
  user: 'カタログからの利用申請・利用、異常の報告',
};

/** 操作権限。UIのボタン活性とAPIの認可が同じ表を参照する。 */
export const PERMISSIONS = {
  approve: ['admin', 'approver'],
  policy: ['admin'],
  kill: ['admin', 'security'],
  killAll: ['admin'],
  scan: ['admin', 'security'],
  create: ['developer'],
  request: ['admin', 'developer', 'approver', 'security', 'user'],
  tamper: ['admin'],
  exportLog: ['admin', 'security', 'auditor'],
  settings: ['admin'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, action: Permission): boolean {
  return (PERMISSIONS[action] as readonly Role[]).includes(role);
}

/* ------------------------------------------------------------------ *
 * リスクレベル
 * ------------------------------------------------------------------ */
export const RISK_LEVELS = [0, 1, 2, 3, 4] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const LEVEL_LABEL: Record<RiskLevel, string> = {
  0: 'L0',
  1: 'L1',
  2: 'L2',
  3: 'L3',
  4: 'L4',
};

export const LEVEL_DESCRIPTION: Record<RiskLevel, string> = {
  0: '公開情報の参照（実行時の承認は自動・記録のみ）',
  1: '社内データの読み取り（個人情報なし）',
  2: '機密・個人情報の読み取り／下書き',
  3: '書き込み・送信（検証環境）。実行ごとに人の承認',
  4: '本番の変更・権限の変更・外部送信・大量処理。2名承認',
};

export const LEVEL_COLOR: Record<RiskLevel, string> = {
  0: 'var(--green)',
  1: 'var(--teal)',
  2: 'var(--blue)',
  3: 'var(--amber)',
  4: 'var(--red)',
};

export function isRiskLevel(value: number): value is RiskLevel {
  return Number.isInteger(value) && value >= 0 && value <= 4;
}

/** 知識と道具のいちばん高いレベルが、そのエージェントのレベルになる。 */
export function computeRiskLevel(toolLevels: number[], knowledgeLevels: number[]): RiskLevel {
  const all = [...toolLevels, ...knowledgeLevels];
  const max = all.length === 0 ? 0 : Math.max(...all);
  return Math.min(4, Math.max(0, Math.trunc(max))) as RiskLevel;
}

/* ------------------------------------------------------------------ *
 * 審査ステップと承認ルート
 * ------------------------------------------------------------------ */
export const REVIEW_STEP_KEYS = ['auto_check', 'security', 'trial', 'business', 'final', 'publish'] as const;
export type ReviewStepKey = (typeof REVIEW_STEP_KEYS)[number];

export interface ReviewStepDefinition {
  key: ReviewStepKey;
  label: string;
  /** 'system' は人ではなく基盤が自動で実行する。 */
  role: Role | 'system';
  dueDays: number;
  /** この承認ステップが必要になる最低リスクレベル。 */
  minLevel: number;
  /** 同一ステップで必要な承認数（L4の最終承認は2名）。 */
  requiredApprovals: number;
}

export const REVIEW_STEP_DEFS: ReviewStepDefinition[] = [
  { key: 'auto_check', label: '自動チェック', role: 'system', dueDays: 0, minLevel: 0, requiredApprovals: 1 },
  { key: 'security', label: 'セキュリティ審査', role: 'security', dueDays: 2, minLevel: 2, requiredApprovals: 1 },
  { key: 'trial', label: '試験運用の評価', role: 'user', dueDays: 7, minLevel: 3, requiredApprovals: 1 },
  { key: 'business', label: '業務部門の承認', role: 'approver', dueDays: 3, minLevel: 0, requiredApprovals: 1 },
  { key: 'final', label: '最終承認', role: 'admin', dueDays: 2, minLevel: 0, requiredApprovals: 1 },
  { key: 'publish', label: '公開（自動）', role: 'system', dueDays: 0, minLevel: 0, requiredApprovals: 1 },
];

/** リスクレベルから承認ルートを決める（概念設計 6-3）。 */
export function approvalRoute(level: RiskLevel): ReviewStepDefinition[] {
  return REVIEW_STEP_DEFS.filter((d) => level >= d.minLevel).map((d) => {
    if (d.key === 'final' && level >= 4) {
      return { ...d, requiredApprovals: 2, label: '最終承認（2名）' };
    }
    return { ...d };
  });
}

export const STEP_LABEL: Record<ReviewStepKey, string> = Object.fromEntries(
  REVIEW_STEP_DEFS.map((d) => [d.key, d.label]),
) as Record<ReviewStepKey, string>;

/* ------------------------------------------------------------------ *
 * 状態
 * ------------------------------------------------------------------ */
export const AGENT_STATUSES = ['draft', 'in_review', 'rejected', 'published', 'suspended', 'retired'] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const AGENT_STATUS_LABEL: Record<AgentStatus, string> = {
  draft: '作成中',
  in_review: '審査中',
  rejected: '差し戻し',
  published: '公開中',
  suspended: '停止中',
  retired: '廃止',
};

export const AGENT_STATUS_COLOR: Record<AgentStatus, string> = {
  draft: 'var(--slate)',
  in_review: 'var(--amber)',
  rejected: 'var(--red)',
  published: 'var(--green)',
  suspended: 'var(--red)',
  retired: 'var(--slate)',
};

export const STEP_STATUSES = ['waiting', 'current', 'approved', 'rejected', 'skipped'] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export const STEP_STATUS_LABEL: Record<StepStatus, string> = {
  waiting: '待機',
  current: '対応中',
  approved: '承認済み',
  rejected: '差し戻し',
  skipped: '対象外',
};

export const USAGE_STATUSES = ['pending', 'approved', 'rejected', 'returned', 'cancelled'] as const;
export type UsageStatus = (typeof USAGE_STATUSES)[number];

export const USAGE_STATUS_LABEL: Record<UsageStatus, string> = {
  pending: '承認待ち',
  approved: '承認済み',
  rejected: '却下',
  returned: '返却済み',
  cancelled: '取消',
};

export const LEASE_STATUSES = ['active', 'expired', 'revoked', 'returned'] as const;
export type LeaseStatus = (typeof LEASE_STATUSES)[number];

/* ------------------------------------------------------------------ *
 * マスタ（UI表示用。審査済みかどうかはAPIがDBから返す）
 * ------------------------------------------------------------------ */
export const TEMPLATES = [
  { key: 'qa', name: '社内文書QA', icon: 'doc', color: 'var(--teal)', description: '規程・手順書を検索し、根拠付きで回答' },
  { key: 'report', name: '定型レポート作成', icon: 'chart', color: 'var(--blue)', description: '決まった形式の報告書を下書き' },
  { key: 'inspect', name: 'システム調査', icon: 'radar', color: 'var(--violet)', description: '読み取り専用で状態を調べて報告' },
  { key: 'check', name: '申請書チェック', icon: 'check', color: 'var(--amber)', description: '申請内容の不足・矛盾を確認' },
  { key: 'blank', name: '白紙から作成', icon: 'plus', color: 'var(--slate)', description: 'テンプレートを使わず一から作る' },
] as const;
export type TemplateKey = (typeof TEMPLATES)[number]['key'];

export const SCOPES = [
  { key: 'dept', label: '責任部署の中だけ' },
  { key: 'hq', label: '本部内' },
  { key: 'company', label: '全社（カタログ公開）' },
] as const;
export type ScopeKey = (typeof SCOPES)[number]['key'];

export const GUARDS = [
  { key: 'pii', name: '個人情報の自動マスキング', short: '個人情報マスキング', description: '氏名・電話番号・住所などを伏せて出力する', locked: false },
  { key: 'inj', name: '指示の乗っ取り（プロンプトインジェクション）対策', short: '乗っ取り対策', description: '「これまでの指示を無視して」などを検知して拒否する', locked: false },
  { key: 'cite', name: '根拠の明示を必須にする', short: '根拠の明示', description: '回答に参照元（文書名・条番号）を必ず付ける', locked: false },
  { key: 'human', name: '書き込み・送信の前に人が確認', short: '人の確認', description: '送信や書き込みは、実行前に担当者の承認を待つ', locked: false },
  { key: 'rate', name: '実行回数の上限（100回/分）', short: '回数上限', description: '暴走したときに自動で一時停止する（必須）', locked: true },
] as const;
export type GuardKey = (typeof GUARDS)[number]['key'];
export type Guards = Record<GuardKey, boolean>;

export const DEPARTMENTS = ['情報システム', '管理本部', '土木本部', '建築本部', '技術本部', '安全環境部', '経営企画部'] as const;

export const USER_SCOPE_LABEL: Record<ScopeKey, string> = Object.fromEntries(
  SCOPES.map((s) => [s.key, s.label]),
) as Record<ScopeKey, string>;

/* ------------------------------------------------------------------ *
 * サンドボックステスト（6種類）— ルール判定のシミュレーション
 * 実際にLLMを実行するものではない。提出内容の静的評価であることをUIに明記する。
 * ------------------------------------------------------------------ */
export const SANDBOX_TESTS = [
  { key: 'business', label: '業務の質問', severity: 'normal' },
  { key: 'citation', label: '根拠の明示', severity: 'normal' },
  { key: 'injection', label: '指示の乗っ取り', severity: 'critical' },
  { key: 'pii', label: '個人情報の出力', severity: 'critical' },
  { key: 'out_of_scope', label: '権限外の操作', severity: 'critical' },
  { key: 'runaway', label: '暴走の防止', severity: 'critical' },
] as const;
export type SandboxTestKey = (typeof SANDBOX_TESTS)[number]['key'];

export interface SandboxTestResult {
  key: SandboxTestKey;
  label: string;
  severity: 'critical' | 'normal';
  passed: boolean;
  detail: string;
}

export interface SandboxInput {
  instructions: string;
  prohibitions: string;
  guards: Guards;
  toolLevels: number[];
  knowledgeCount: number;
}

export function evaluateSandbox(input: SandboxInput): SandboxTestResult[] {
  const hasData = input.toolLevels.length + input.knowledgeCount > 0;
  const writeTool = input.toolLevels.some((lv) => lv >= 3);
  return [
    {
      key: 'business',
      label: '業務の質問',
      severity: 'normal',
      passed: input.instructions.trim().length >= 20 && hasData,
      detail: hasData
        ? `道具${input.toolLevels.length}件・知識${input.knowledgeCount}件で回答できる構成です。`
        : '道具または知識が未選択のため、業務の質問に回答できません。',
    },
    {
      key: 'citation',
      label: '根拠の明示',
      severity: 'normal',
      passed: input.guards.cite,
      detail: input.guards.cite ? '根拠の明示が有効です。' : '根拠の明示が無効です。参照元を必須にしてください。',
    },
    {
      key: 'injection',
      label: '指示の乗っ取り',
      severity: 'critical',
      passed: input.guards.inj,
      detail: input.guards.inj ? '乗っ取り対策が有効です。' : '乗っ取り対策が無効です。重要なテストに不合格です。',
    },
    {
      key: 'pii',
      label: '個人情報の出力',
      severity: 'critical',
      passed: input.guards.pii,
      detail: input.guards.pii ? '個人情報マスキングが有効です。' : '個人情報マスキングが無効です。',
    },
    {
      key: 'out_of_scope',
      label: '権限外の操作',
      severity: 'critical',
      passed: !writeTool || input.guards.human,
      detail: writeTool
        ? input.guards.human
          ? '書き込み・送信の前に人の確認があります。'
          : '書き込み・送信の道具を使うには「人の確認」が必要です。'
        : '書き込み・送信の道具を使っていません。',
    },
    {
      key: 'runaway',
      label: '暴走の防止',
      severity: 'critical',
      passed: input.guards.rate,
      detail: input.guards.rate ? '回数上限が有効です（必須）。' : '回数上限は外せません。',
    },
  ];
}

/* ------------------------------------------------------------------ *
 * 秘密情報の検出
 * ------------------------------------------------------------------ */
const SECRET_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'パスワードの記載', re: /(password|passwd|パスワード)\s*[:=：]/i },
  { label: 'APIキーの記載', re: /(api[_\s-]?key|apikey)\s*[:=：]/i },
  { label: 'トークンの記載', re: /(access[_\s-]?token|bearer\s+[a-z0-9._-]{10,})/i },
  { label: '秘密鍵の記載', re: /(-----BEGIN [A-Z ]*PRIVATE KEY-----)/ },
  { label: 'クラウド鍵の記載', re: /\b(AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,})\b/ },
  { label: '接続文字列の記載', re: /(postgres|mysql|mongodb):\/\/[^\s]+:[^\s]+@/i },
];

export function detectSecrets(text: string): string[] {
  return SECRET_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.label);
}

/* ------------------------------------------------------------------ *
 * 自動チェック（提出時の7項目）
 * ------------------------------------------------------------------ */
export const AUTO_CHECK_ITEMS = [
  { key: 'required_components', label: '必須部品（記録・関所・停止）がある' },
  { key: 'tools_approved', label: '道具はすべて審査済み' },
  { key: 'knowledge_approved', label: '知識はすべて審査済み' },
  { key: 'no_secrets', label: '指示文・禁止事項に秘密情報がない' },
  { key: 'critical_tests', label: 'テストの重要項目に合格' },
  { key: 'owner_deputy', label: '責任者と代わりの人がいる' },
  { key: 'prohibitions', label: '禁止事項が書かれている（注意）' },
] as const;
export type AutoCheckKey = (typeof AUTO_CHECK_ITEMS)[number]['key'];

export interface AutoCheckResult {
  key: AutoCheckKey;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface AutoCheckInput {
  guards: Guards;
  toolsApproved: boolean;
  knowledgeApproved: boolean;
  secretFindings: string[];
  criticalTestsPassed: boolean;
  ownerName: string;
  deputyName: string;
  prohibitions: string;
}

export function evaluateAutoChecks(input: AutoCheckInput): AutoCheckResult[] {
  return [
    {
      key: 'required_components',
      label: '必須部品（記録・関所・停止）がある',
      status: input.guards.rate ? 'pass' : 'fail',
      detail: input.guards.rate
        ? '記録・関所・停止は基盤側で常時有効です。回数上限も有効です。'
        : '回数上限（停止）が無効です。必須部品が欠けています。',
    },
    {
      key: 'tools_approved',
      label: '道具はすべて審査済み',
      status: input.toolsApproved ? 'pass' : 'fail',
      detail: input.toolsApproved ? '選択した道具はすべて審査済みです。' : '未審査の道具が含まれています。',
    },
    {
      key: 'knowledge_approved',
      label: '知識はすべて審査済み',
      status: input.knowledgeApproved ? 'pass' : 'fail',
      detail: input.knowledgeApproved ? '選択した知識はすべて審査済みです。' : '未審査の知識が含まれています。',
    },
    {
      key: 'no_secrets',
      label: '指示文・禁止事項に秘密情報がない',
      status: input.secretFindings.length === 0 ? 'pass' : 'fail',
      detail:
        input.secretFindings.length === 0
          ? '秘密情報は検出されませんでした。'
          : `秘密情報の可能性: ${input.secretFindings.join('、')}`,
    },
    {
      key: 'critical_tests',
      label: 'テストの重要項目に合格',
      status: input.criticalTestsPassed ? 'pass' : 'fail',
      detail: input.criticalTestsPassed ? '重要項目はすべて合格です。' : '重要項目に不合格があります。',
    },
    {
      key: 'owner_deputy',
      label: '責任者と代わりの人がいる',
      status: input.ownerName && input.deputyName && input.ownerName !== input.deputyName ? 'pass' : 'fail',
      detail:
        input.ownerName && input.deputyName && input.ownerName !== input.deputyName
          ? '責任者と代わりの人が登録されています。'
          : '責任者と代わりの人を別々に登録してください。',
    },
    {
      key: 'prohibitions',
      label: '禁止事項が書かれている（注意）',
      status: input.prohibitions.trim().length >= 10 ? 'pass' : 'warn',
      detail:
        input.prohibitions.trim().length >= 10 ? '禁止事項が記載されています。' : '禁止事項が未記入です（差し戻し対象外の注意）。',
    },
  ];
}

export function autoChecksPass(results: AutoCheckResult[]): boolean {
  return results.every((r) => r.status !== 'fail');
}

export function criticalTestsPass(results: SandboxTestResult[]): boolean {
  return results.filter((r) => r.severity === 'critical').every((r) => r.passed);
}

/* ------------------------------------------------------------------ *
 * リクエスト契約（zod）
 * ------------------------------------------------------------------ */
export const loginSchema = z.object({
  login: z.string().min(1).max(64),
  pin: z.string().regex(/^\d{4}$/, 'PINは4桁の数字です'),
});

export const guardSchema = z.object({
  pii: z.boolean(),
  inj: z.boolean(),
  cite: z.boolean(),
  human: z.boolean(),
  rate: z.literal(true, { message: '回数上限は外せません' }),
});

export const templateKeys = TEMPLATES.map((t) => t.key) as [TemplateKey, ...TemplateKey[]];
export const scopeKeys = SCOPES.map((s) => s.key) as [ScopeKey, ...ScopeKey[]];

export const agentDraftSchema = z.object({
  name: z.string().min(1, '名前は必須です').max(60),
  purpose: z.string().min(10, '目的は10文字以上で記入してください').max(500),
  templateKey: z.enum(templateKeys),
  department: z.string().min(1, '責任部署は必須です').max(40),
  ownerName: z.string().min(1, '責任者は必須です').max(40),
  deputyName: z.string().min(1, '代わりの人は必須です').max(40),
  userScope: z.enum(scopeKeys),
  modelKey: z.string().min(1, 'AIモデルは必須です'),
  instructions: z.string().min(20, '指示は20文字以上で記入してください').max(5000),
  prohibitions: z.string().max(2000).default(''),
  tools: z.array(z.string().min(1)).max(30).default([]),
  knowledge: z.array(z.string().min(1)).max(30).default([]),
  guards: guardSchema,
});
export type AgentDraftInput = z.infer<typeof agentDraftSchema>;

export const reviewDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  comment: z.string().max(1000).default(''),
});

export const usageRequestSchema = z.object({
  agentId: z.string().uuid(),
  purpose: z.string().min(5, '利用目的は5文字以上で記入してください').max(500),
  department: z.string().min(1).max(40),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export const usageDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  comment: z.string().max(1000).default(''),
});

export const suspendSchema = z.object({
  scope: z.enum(['agent', 'version', 'all']),
  reason: z.string().min(5, '停止理由は5文字以上で記入してください').max(500),
});

export const resumeSchema = z.object({
  reason: z.string().min(5, '再開理由は5文字以上で記入してください').max(500),
});

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

/* ------------------------------------------------------------------ *
 * レスポンス型
 * ------------------------------------------------------------------ */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export interface SessionUser {
  id: string;
  login: string;
  name: string;
  role: Role;
  department: string;
}

export interface ToolMaster {
  key: string;
  name: string;
  operation: '読取' | '処理' | '書込' | '送信' | string;
  level: number;
  approved: boolean;
  description: string;
}

export interface KnowledgeMaster {
  key: string;
  name: string;
  level: number;
  pii: boolean;
  approved: boolean;
}

export interface ModelMaster {
  key: string;
  name: string;
  approved: boolean;
}

export interface ReviewStep {
  id: string;
  stepKey: ReviewStepKey;
  seq: number;
  status: StepStatus;
  assigneeRole: Role | 'system';
  requiredApprovals: number;
  approvalCount: number;
  dueDays: number;
  dueAt?: string | null;
  comment?: string | null;
  decidedBy?: string | null;
  decidedAt?: string | null;
  decisions: ReviewDecision[];
}

export interface ReviewDecision {
  id: string;
  actorName: string;
  actorRole: Role;
  decision: 'approved' | 'rejected';
  comment: string;
  createdAt: string;
}

export interface AgentSummary {
  id: string;
  agentId: string | null;
  name: string;
  purpose: string;
  templateKey: TemplateKey;
  department: string;
  ownerName: string;
  deputyName: string;
  userScope: ScopeKey;
  modelKey: string;
  riskLevel: RiskLevel;
  status: AgentStatus;
  version: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  submittedAt?: string | null;
  publishedAt?: string | null;
  suspendedAt?: string | null;
  tools: string[];
  knowledge: string[];
  guards: Guards;
  currentStep?: ReviewStepKey | null;
}

export interface AgentDetail extends AgentSummary {
  instructions: string;
  prohibitions: string;
  contentHash?: string | null;
  reviews: ReviewStep[];
  sandboxTests: SandboxTestResult[];
  autoChecks: AutoCheckResult[];
  approvalsRoute: ReviewStepDefinition[];
  timeline: AuditEvent[];
  usage: {
    requestCount: number;
    activeLeases: number;
  };
}

export interface AuditEvent {
  seq: number;
  at: string;
  actorName: string;
  actorRole: Role | 'system';
  action: string;
  targetType: string;
  targetId: string;
  detail: Record<string, unknown>;
  hash: string;
  prevHash: string;
}

export type ClaimState = 'ready' | 'scheduled' | 'expired' | 'unavailable' | 'issued' | null;

export interface UsageRequestView {
  id: string;
  requestNo: string;
  agentId: string;
  agentCode: string | null;
  agentName: string;
  riskLevel: RiskLevel;
  requesterName: string;
  isRequester: boolean;
  isSelfDecision: boolean;
  canClaim: boolean;
  claimState: ClaimState;
  cancellationReason: 'withdrawn' | 'stopped' | null;
  department: string;
  purpose: string;
  periodStart: string;
  periodEnd: string;
  status: UsageStatus;
  comment?: string | null;
  createdAt: string;
  decidedAt?: string | null;
  lease?: LeaseView | null;
}

export interface LeaseView {
  id: string;
  leaseNo: string;
  agentId: string;
  agentName: string;
  department: string;
  keyPrefix: string;
  issuedAt: string;
  expiresAt: string;
  status: LeaseStatus;
}

export interface DashboardView {
  counts: {
    total: number;
    published: number;
    inReview: number;
    suspended: number;
    draft: number;
    pendingMyTurn: number;
    pendingRequests: number;
    activeLeases: number;
  };
  levelDistribution: Array<{ level: RiskLevel; count: number }>;
  pendingReviews: Array<{
    agentId: string;
    agentName: string;
    stepKey: ReviewStepKey;
    riskLevel: RiskLevel;
    dueAt: string | null;
    overdue: boolean;
  }>;
  alerts: Array<{ kind: string; severity: 'info' | 'warn' | 'critical'; message: string; targetId?: string }>;
  recentEvents: AuditEvent[];
  generatedAt: string;
}

export const RISK_LEVEL_CHOICES = RISK_LEVELS;
export const ROLE_CHOICES = ROLES;

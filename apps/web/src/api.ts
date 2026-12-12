import type {
  AgentDetail,
  AgentDraftInput,
  AgentSummary,
  AuditEvent,
  DashboardView,
  KnowledgeMaster,
  LeaseView,
  ModelMaster,
  ReviewStepKey,
  RiskLevel,
  ScopeKey,
  SessionUser,
  ToolMaster,
  UsageRequestView,
  UsageStatus,
} from '@agenthub/shared';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  const response = await fetch(path, { credentials: 'include', ...init, headers });
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) {
    const body = data as { error?: { code?: string; message?: string; details?: unknown } } | null;
    throw new ApiError(
      response.status,
      body?.error?.code ?? 'ERROR',
      body?.error?.message ?? `通信エラーが発生しました（${response.status}）`,
      body?.error?.details,
    );
  }
  return data as T;
}

function post<T>(path: string, payload?: unknown): Promise<T> {
  return request<T>(path, { method: 'POST', body: JSON.stringify(payload ?? {}) });
}

export interface DemoUser {
  login: string;
  name: string;
  role: SessionUser['role'];
  department: string;
}

export interface MastersResponse {
  tools: ToolMaster[];
  knowledge: KnowledgeMaster[];
  models: ModelMaster[];
  departments: string[];
  templates: Array<{ key: string; name: string; icon: string; color: string; description: string }>;
  scopes: Array<{ key: ScopeKey; label: string }>;
  guards: Array<{ key: string; name: string; short: string; description: string; locked: boolean }>;
}

export interface AgentListResponse {
  agents: AgentSummary[];
  view: string;
}

export interface SubmitResponse {
  result: {
    status: string;
    version: number;
    riskLevel: RiskLevel;
    route: Array<{ key: ReviewStepKey; label: string; role: string; requiredApprovals: number }>;
    autoChecks: Array<{ key: string; label: string; status: string; detail: string }>;
    sandboxTests: Array<{ key: string; label: string; severity: string; passed: boolean; detail: string }>;
  };
  agent: AgentDetail;
}

export interface DecisionResponse {
  result: {
    agentStatus: string;
    stepStatus: string;
    published: boolean;
    agentCode: string | null;
  };
}

export interface SuspendResponse {
  result: {
    suspended: Array<{ id: string; name: string; code: string | null }>;
    revokedLeases: number;
    blockedAtGateway: number;
    runningJobsCancelled: number;
  };
}

export interface ResumeRequest {
  id: string;
  agentId: string;
  agentName: string;
  reason: string;
  requestedBy: string;
  needsReview: boolean;
  canDecide: boolean;
}

export interface UsageDecisionResponse {
  requestId: string;
  status: 'approved' | 'rejected';
}

export interface UsageClaimResponse {
  lease: LeaseView;
  plainKey: string;
}

export interface AuditLogsResponse {
  logs: AuditEvent[];
  total: number;
  page: number;
  pageSize: number;
}

export const api = {
  demoUsers: () =>
    request<{ demo: boolean; hint: string; users: DemoUser[] }>('/api/auth/demo-users'),
  login: (login: string, pin: string) => post<{ user: SessionUser }>('/api/auth/login', { login, pin }),
  logout: () => post<{ ok: boolean }>('/api/auth/logout'),
  me: () => request<{ user: SessionUser }>('/api/auth/me'),
  masters: () => request<MastersResponse>('/api/masters'),
  dashboard: () => request<{ dashboard: DashboardView }>('/api/dashboard'),

  agents: (params: { view?: string; q?: string; status?: string; level?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.view) query.set('view', params.view);
    if (params.q) query.set('q', params.q);
    if (params.status) query.set('status', params.status);
    if (typeof params.level === 'number') query.set('level', String(params.level));
    return request<AgentListResponse>(`/api/agents?${query.toString()}`);
  },
  agent: (id: string) => request<{ agent: AgentDetail }>(`/api/agents/${id}`),
  createAgent: (input: AgentDraftInput) => post<{ id: string }>('/api/agents', input),
  updateAgent: (id: string, input: AgentDraftInput) =>
    request<{ agent: AgentDetail }>(`/api/agents/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  submitAgent: (id: string) => post<SubmitResponse>(`/api/agents/${id}/submit`),
  decide: (id: string, stepKey: string, decision: 'approved' | 'rejected', comment: string) =>
    post<DecisionResponse>(`/api/agents/${id}/reviews/${stepKey}/decision`, { decision, comment }),
  suspend: (id: string, scope: 'agent' | 'version' | 'all', reason: string) =>
    post<SuspendResponse>(`/api/agents/${id}/suspend`, { scope, reason }),
  requestResume: (id: string, reason: string) => post<{ id: string }>(`/api/agents/${id}/resume-requests`, { reason }),
  resumeRequests: () => request<{ requests: ResumeRequest[] }>('/api/resume-requests'),
  decideResume: (id: string, decision: 'approved' | 'rejected', comment: string) =>
    post<{ status: 'approved' | 'reviewed' | 'rejected' }>(`/api/resume-requests/${id}/decision`, { decision, comment }),

  usageRequests: (status?: UsageStatus) =>
    request<{ requests: UsageRequestView[] }>(`/api/usage-requests${status ? `?status=${status}` : ''}`),
  createUsageRequest: (input: { agentId: string; purpose: string; department: string; periodStart: string; periodEnd: string }) =>
    post<{ id: string; requestNo: string }>('/api/usage-requests', input),
  decideUsage: (id: string, decision: 'approved' | 'rejected', comment: string) =>
    post<UsageDecisionResponse>(`/api/usage-requests/${id}/decision`, { decision, comment }),
  withdrawUsage: (id: string) =>
    post<{ requestId: string; status: 'cancelled' }>(`/api/usage-requests/${id}/withdraw`),
  claimUsage: (id: string) => post<UsageClaimResponse>(`/api/usage-requests/${id}/claim`),
  leases: () => request<{ leases: LeaseView[] }>('/api/leases'),
  returnLease: (id: string, reason: string) => post<{ ok: boolean }>(`/api/leases/${id}/return`, { reason }),
  revokeLease: (id: string, reason: string) => post<{ ok: boolean }>(`/api/leases/${id}/revoke`, { reason }),

  auditLogs: (params: { page?: number; pageSize?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.page) query.set('page', String(params.page));
    if (params.pageSize) query.set('pageSize', String(params.pageSize));
    return request<AuditLogsResponse>(`/api/audit-logs?${query.toString()}`);
  },
  verifyAudit: () =>
    request<{
      verification: {
        valid: boolean;
        count: number;
        firstInvalidSeq: number | null;
        checkedAt: string;
        expectedHead: string | null;
        actualHead: string | null;
        brokenReason: string | null;
      };
    }>('/api/audit-logs/verify'),
};

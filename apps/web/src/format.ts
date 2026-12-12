import {
  AGENT_STATUS_LABEL,
  LEVEL_COLOR,
  LEVEL_LABEL,
  STEP_LABEL,
  USAGE_STATUS_LABEL,
  type AgentStatus,
  type ReviewStepKey,
  type RiskLevel,
  type UsageStatus,
} from '@agenthub/shared';

export function fmtDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fmtDate(value: string | null | undefined): string {
  if (!value) return '—';
  // 利用期間は日本の暦日。ブラウザのタイムゾーンに合わせて日をずらさない。
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.replaceAll('-', '/');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
}

export function fmtRelative(value: string | null | undefined): string {
  if (!value) return '—';
  const diff = Date.now() - new Date(value).getTime();
  if (Number.isNaN(diff)) return '—';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'たった今';
  if (minutes < 60) return `${minutes}分前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}時間前`;
  return `${Math.floor(hours / 24)}日前`;
}

export const STATUS_TONE: Record<AgentStatus, 'green' | 'amber' | 'red' | 'blue' | 'slate'> = {
  published: 'green',
  in_review: 'amber',
  rejected: 'red',
  suspended: 'red',
  draft: 'slate',
  retired: 'slate',
};

export function statusBadge(status: AgentStatus): { label: string; tone: string } {
  return { label: AGENT_STATUS_LABEL[status], tone: STATUS_TONE[status] };
}

export function levelBadge(level: RiskLevel): { label: string; tone: string; color: string } {
  const tone = level >= 4 ? 'red' : level === 3 ? 'amber' : level === 2 ? 'blue' : level === 1 ? 'teal' : 'green';
  return { label: LEVEL_LABEL[level], tone, color: LEVEL_COLOR[level] };
}

export function stepLabel(step: ReviewStepKey | null | undefined): string {
  return step ? STEP_LABEL[step] : '—';
}

export function usageLabel(status: UsageStatus): string {
  return USAGE_STATUS_LABEL[status];
}

export function pct(value: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((value / total) * 100);
}

export function todayISO(offsetDays = 0): string {
  const jst = new Date(Date.now() + offsetDays * 86400000 + 9 * 3600000);
  return jst.toISOString().slice(0, 10);
}

export function initials(name: string): string {
  return name.trim().charAt(0) || '?';
}

export const ACTION_LABEL: Record<string, string> = {
  'agent.created': 'エージェント作成',
  'agent.updated': 'エージェント更新',
  'agent.submitted': '提出',
  'agent.published': '公開',
  'agent.suspended': '緊急停止',
  'agent.resume_requested': '再開申請',
  'agent.resume_reviewed': '再開の一次承認',
  'agent.resume_rejected': '再開申請の却下',
  'agent.resumed': '再開',
  'agent.retired': '廃止',
  'review.approved': '審査承認',
  'review.rejection_recorded': '差し戻し',
  'review.rejected': '差し戻し',
  'review.approval_recorded': '承認記録',
  'request.created': '利用申請',
  'request.approved': '申請承認',
  'request.rejected': '申請却下',
  'request.withdrawn': '申請取り下げ',
  'lease.issued': '鍵の発行',
  'lease.returned': '返却',
  'lease.revoked': '鍵の失効',
  'auth.login': 'ログイン',
  'auth.logout': 'ログアウト',
  'auth.login_failed': 'ログイン失敗',
};

export function actionLabel(action: string): string {
  return ACTION_LABEL[action] ?? action;
}

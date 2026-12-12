import { STEP_LABEL, type AuditEvent, type DashboardView, type RiskLevel, type Role, type ReviewStepKey, type SessionUser } from '@agenthub/shared';
import type { DbPool } from '../db';
import { currentSubject } from '../identity';
import { expireLeases } from './requests';

function iso(value: Date | string | null | undefined): string | null {
  return value ? new Date(value).toISOString() : null;
}

function canActOnStep(role: Role, stepKey: ReviewStepKey, assigneeRole: string, requiredApprovals: number): boolean {
  // 段階ごとの担当ロールだけが判断できる（基盤管理者も最終承認以外は担当しない）。
  if (stepKey === 'final' && requiredApprovals > 1 && role === 'security') return true;
  return assigneeRole === role;
}

export async function getDashboard(pool: DbPool, user: SessionUser): Promise<DashboardView> {
  await expireLeases(pool);
  const viewer = [user.role, user.id, currentSubject()];
  const ownRequest = 'r.requester_id = $2 and (r.requester_subject is null or r.requester_subject = $3)';
  const [countsResult, levelsResult, reviewsResult, requestsResult, leasesResult, eventsResult, suspendedResult] = await Promise.all([
    pool.query(
      `select
         count(*)::int as total,
         count(*) filter (where status = 'published')::int as published,
         count(*) filter (where status = 'in_review')::int as in_review,
         count(*) filter (where status = 'suspended')::int as suspended,
         count(*) filter (where status = 'draft')::int as draft
       from agents`,
    ),
    pool.query(`select risk_level, count(*)::int as count from agents group by risk_level order by risk_level`),
    pool.query(
      `select a.id, a.name, a.risk_level, rs.step_key, rs.assignee_role, rs.required_approvals, rs.due_at,
              exists (select 1 from review_decisions rd
                       where rd.step_id = rs.id and rd.actor_role = $1 and rd.decision = 'approved') as already_approved
         from agents a
         join review_steps rs on rs.agent_id = a.id and rs.agent_version = a.version and rs.status = 'current'
        where a.status = 'in_review'
        order by rs.due_at nulls last`,
      [user.role],
    ),
    pool.query(
      `select count(*)::int as count from usage_requests r
        where r.status = 'pending' and ($1 in ('admin','approver') or (${ownRequest}))`,
      viewer,
    ),
    pool.query(
      `select count(*)::int as count from leases l
         left join usage_requests r on r.id = l.request_id
        where l.status = 'active' and l.expires_at > now()
          and ($1 in ('admin','approver','auditor','security') or (${ownRequest}))`,
      viewer,
    ),
    pool.query(
      `select seq, at, actor_name, actor_role, action, target_type, target_id, detail, hash, prev_hash
         from audit_logs order by seq desc limit 12`,
    ),
    pool.query(`select id, name, agent_id, suspended_at from agents where status = 'suspended' order by suspended_at desc`),
  ]);

  const reviews = reviewsResult.rows.map((r) => ({
    agentId: r.id as string,
    agentName: r.name as string,
    stepKey: r.step_key as ReviewStepKey,
    riskLevel: r.risk_level as RiskLevel,
    dueAt: iso(r.due_at),
    overdue: r.due_at ? new Date(r.due_at).getTime() < Date.now() : false,
    assigneeRole: r.assignee_role as string,
    requiredApprovals: Number(r.required_approvals),
    alreadyApproved: r.already_approved as boolean,
  }));
  const myTurn = reviews.filter((r) => !r.alreadyApproved && canActOnStep(user.role, r.stepKey, r.assigneeRole, r.requiredApprovals));

  const activeLeases = await pool.query(
    `select l.*, a.name as agent_name from leases l join agents a on a.id = l.agent_id
      where l.status = 'active' and l.expires_at > now() and l.expires_at < now() + interval '3 days'
        and ($1 in ('admin','approver','auditor','security') or exists (
          select 1 from usage_requests r where r.id = l.request_id and ${ownRequest}))
      order by l.expires_at limit 10`,
    viewer,
  );

  const alerts: DashboardView['alerts'] = [];
  for (const row of suspendedResult.rows) {
    alerts.push({
      kind: 'suspended',
      severity: 'critical',
      message: `停止中のエージェント: ${row.name}（${row.agent_id ?? 'ID未発行'}）`,
      targetId: row.id,
    });
  }
  for (const step of reviews.filter((r) => r.overdue).slice(0, 5)) {
    alerts.push({
      kind: 'overdue',
      severity: 'warn',
      message: `審査が目安日数を超過: ${step.agentName} / ${STEP_LABEL[step.stepKey]}`,
      targetId: step.agentId,
    });
  }
  for (const lease of activeLeases.rows) {
    alerts.push({
      kind: 'lease_expiring',
      severity: 'warn',
      message: `鍵の期限が近い: ${lease.lease_no}（${lease.agent_name}）`,
      targetId: lease.id,
    });
  }

  const counts = countsResult.rows[0];
  const dashboard: DashboardView = {
    counts: {
      total: counts.total,
      published: counts.published,
      inReview: counts.in_review,
      suspended: counts.suspended,
      draft: counts.draft,
      pendingMyTurn: myTurn.length,
      pendingRequests: requestsResult.rows[0].count,
      activeLeases: leasesResult.rows[0].count,
    },
    levelDistribution: [0, 1, 2, 3, 4].map((level) => ({
      level: level as RiskLevel,
      count: Number(levelsResult.rows.find((r) => r.risk_level === level)?.count ?? 0),
    })),
    pendingReviews: myTurn.slice(0, 8).map((r) => ({
      agentId: r.agentId,
      agentName: r.agentName,
      stepKey: r.stepKey,
      riskLevel: r.riskLevel,
      dueAt: r.dueAt,
      overdue: r.overdue,
    })),
    alerts: alerts.slice(0, 8),
    recentEvents: eventsResult.rows.map(
      (r): AuditEvent => ({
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
      }),
    ),
    generatedAt: new Date().toISOString(),
  };
  return dashboard;
}

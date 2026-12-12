import type { LeaseView, RiskLevel, SessionUser, UsageRequestView, UsageStatus } from '@agenthub/shared';
import { can } from '@agenthub/shared';
import type { DbClient, DbPool } from '../db';
import { withTransaction } from '../db';
import { writeAudit } from '../audit';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { newLeaseKey, sha256 } from '../security';
import type { AgentRow } from './agents';

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return new Date(value).toISOString();
}

function dateOnly(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

async function nextNo(client: { query: (text: string, params?: unknown[]) => Promise<{ rows: Array<{ nextval: string }> }> }, seq: string, prefix: string): Promise<string> {
  const result = await client.query(`select nextval($1) as nextval`, [seq]);
  return `${prefix}-${new Date().getFullYear()}-${String(Number(result.rows[0].nextval)).padStart(4, '0')}`;
}

export interface CreateUsageInput {
  agentId: string;
  purpose: string;
  department: string;
  periodStart: string;
  periodEnd: string;
}

export async function createUsageRequest(
  pool: DbPool,
  user: SessionUser,
  input: CreateUsageInput,
): Promise<{ id: string; requestNo: string }> {
  if (!can(user.role, 'request')) throw forbidden('利用申請を行う権限がありません');
  if (input.periodEnd < input.periodStart) throw badRequest('期間の終了日は開始日以降にしてください');
  return withTransaction(pool, async (client) => {
    // 公開状態の確認から申請の保存まで、停止・廃止との順序を確定させる。
    const { rows: [agent] } = await client.query<Pick<AgentRow, 'id' | 'agent_id' | 'name' | 'status'>>(
      `select id, agent_id, name, status from agents where id = $1 for share`,
      [input.agentId],
    );
    if (!agent) throw notFound('エージェントが見つかりません');
    if (agent.status !== 'published') throw conflict('公開中のエージェントだけ利用申請できます');
    const requestNo = await nextNo(client, 'request_no_seq', 'REQ');
    const inserted = await client.query<{ id: string }>(
      `insert into usage_requests
         (request_no, agent_id, requester_id, requester_name, department, purpose, period_start, period_end, status)
       values ($1,$2,$3,$4,$5,$6,$7,$8,'pending') returning id`,
      [requestNo, agent.id, user.id, user.name, input.department, input.purpose, input.periodStart, input.periodEnd],
    );
    await writeAudit(client, {
      actorId: user.id, actorName: user.name, actorRole: user.role,
      action: 'request.created', targetType: 'usage_request', targetId: inserted.rows[0].id,
      detail: { requestNo, agentId: agent.agent_id ?? agent.name, agentUuid: agent.id, periodStart: input.periodStart, periodEnd: input.periodEnd },
    });
    return { id: inserted.rows[0].id, requestNo };
  });
}

/** 全利用者の申請・貸出を参照できるロール。それ以外は自分の分だけ。 */
export function seesAllRequests(role: SessionUser['role']): boolean {
  return ['admin', 'approver', 'auditor', 'security'].includes(role);
}

// 一覧を開いた順序にかかわらず、期限を過ぎた鍵を有効と表示しない。
const LEASE_STATUS = `case when l.status='active' and l.expires_at <= now() then 'expired' else l.status end`;

const REQUEST_SELECT = `
  select r.*, a.name as agent_name, a.agent_id as agent_code, a.risk_level,
         l.id as lease_id, l.lease_no, l.key_prefix, l.issued_at, l.expires_at, ${LEASE_STATUS} as lease_status
    from usage_requests r
    join agents a on a.id = r.agent_id
    left join lateral (
      select * from leases where request_id = r.id order by issued_at desc limit 1
    ) l on true`;

export async function listUsageRequests(pool: DbPool, user: SessionUser, status?: UsageStatus): Promise<UsageRequestView[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (status) {
    params.push(status);
    conditions.push(`r.status = $${params.length}`);
  }
  // 申請者本人・承認者・管理者・監査は全件、それ以外は自分の申請のみ。
  if (!seesAllRequests(user.role)) {
    params.push(user.id);
    conditions.push(`r.requester_id = $${params.length}`);
  }
  const sql = `${REQUEST_SELECT} ${conditions.length ? `where ${conditions.join(' and ')}` : ''} order by r.created_at desc limit 200`;
  const rows = await pool.query(sql, params);
  return rows.rows.map((r) => ({
    id: r.id,
    requestNo: r.request_no,
    agentId: r.agent_id,
    agentCode: r.agent_code,
    agentName: r.agent_name,
    riskLevel: r.risk_level as RiskLevel,
    requesterName: r.requester_name,
    isRequester: r.requester_id === user.id,
    department: r.department,
    purpose: r.purpose,
    periodStart: dateOnly(r.period_start),
    periodEnd: dateOnly(r.period_end),
    status: r.status as UsageStatus,
    comment: r.comment,
    createdAt: iso(r.created_at)!,
    decidedAt: iso(r.decided_at),
    lease: r.lease_id
      ? {
          id: r.lease_id,
          leaseNo: r.lease_no,
          agentId: r.agent_id,
          agentName: r.agent_name,
          department: r.department,
          keyPrefix: r.key_prefix,
          issuedAt: iso(r.issued_at)!,
          expiresAt: iso(r.expires_at)!,
          status: r.lease_status,
        }
      : null,
  }));
}

export interface DecisionOutcome {
  requestId: string;
  status: UsageStatus;
  lease: LeaseView | null;
  /** 発行時に一度だけ返す平文キー。DBにはハッシュのみ保存する。 */
  plainKey: string | null;
}

export async function decideUsageRequest(
  pool: DbPool,
  user: SessionUser,
  requestId: string,
  decision: 'approved' | 'rejected',
  comment: string,
): Promise<DecisionOutcome> {
  return withTransaction(pool, async (client) => {
    const result = await client.query(
      `select r.*, a.name as agent_name, a.risk_level, a.status as agent_status
         from usage_requests r join agents a on a.id = r.agent_id
        where r.id = $1
          for update of r
          for share of a`, // エージェント行もロックし、緊急停止と鍵の発行を直列化する
      [requestId],
    );
    const request = result.rows[0];
    if (!request) throw notFound('利用申請が見つかりません');
    if (request.status !== 'pending') throw conflict('承認待ちの申請ではありません');

    const isAdmin = user.role === 'admin';
    const isApprover = user.role === 'approver';
    const level = Number(request.risk_level);
    if (level >= 2 && !isAdmin) throw forbidden('L2以上のエージェントの利用申請は基盤管理者だけが承認できます');
    if (!isAdmin && !isApprover) throw forbidden('利用申請を承認できるのは承認者または基盤管理者です');

    if (decision === 'rejected') {
      await client.query(
        `update usage_requests set status='rejected', approver_id=$1, approver_name=$2, comment=$3, decided_at=now() where id=$4`,
        [user.id, user.name, comment, requestId],
      );
      await writeAudit(client, {
        actorId: user.id, actorName: user.name, actorRole: user.role,
        action: 'request.rejected', targetType: 'usage_request', targetId: requestId,
        detail: { requestNo: request.request_no, comment },
      });
      return { requestId, status: 'rejected', lease: null, plainKey: null };
    }

    if (request.agent_status !== 'published') throw conflict('停止中または公開終了のエージェントには貸出できません');
    const plainKey = newLeaseKey();
    const leaseNo = await nextNo(client, 'lease_no_seq', 'LSE');
    const expiresAt = new Date(`${dateOnly(request.period_end)}T23:59:59+09:00`);
    if (expiresAt.getTime() <= Date.now()) throw badRequest('利用期間の終了日が過去です');

    const lease = await client.query<{ id: string }>(
      `insert into leases (lease_no, agent_id, request_id, department, key_hash, key_prefix, expires_at, status)
       values ($1,$2,$3,$4,$5,$6,$7,'active') returning id`,
      [leaseNo, request.agent_id, requestId, request.department, sha256(plainKey), plainKey.slice(0, 12), expiresAt.toISOString()],
    );
    await client.query(
      `update usage_requests set status='approved', approver_id=$1, approver_name=$2, comment=$3, decided_at=now() where id=$4`,
      [user.id, user.name, comment, requestId],
    );
    await writeAudit(client, {
      actorId: user.id, actorName: user.name, actorRole: user.role,
      action: 'lease.issued', targetType: 'usage_request', targetId: requestId,
      detail: { requestNo: request.request_no, leaseNo, agentId: request.agent_id, expiresAt: expiresAt.toISOString(), keyPrefix: plainKey.slice(0, 12) },
    });
    return {
      requestId,
      status: 'approved',
      lease: {
        id: lease.rows[0].id,
        leaseNo,
        agentId: request.agent_id,
        agentName: request.agent_name,
        department: request.department,
        keyPrefix: plainKey.slice(0, 12),
        issuedAt: new Date().toISOString(),
        expiresAt: expiresAt.toISOString(),
        status: 'active',
      },
      plainKey,
    };
  });
}

/** 行ロック取得後の時刻で判定。期限切れなら期限切れへの更新だけを確定し、呼び出し側で409を返す。 */
async function finishLease(client: DbClient, leaseId: string, action: 'returned' | 'revoked'): Promise<boolean> {
  const result = await client.query(
    `update leases
        set status = case when expires_at <= statement_timestamp() then 'expired' else $2 end,
            revoked_at = case when $2 = 'revoked' and expires_at > statement_timestamp() then statement_timestamp() end
      where id = $1 and status = 'active' returning status`,
    [leaseId, action],
  );
  return result.rows[0]?.status === action;
}

export async function returnLease(pool: DbPool, user: SessionUser, leaseId: string, reason: string): Promise<void> {
  const returned = await withTransaction(pool, async (client) => {
    const result = await client.query(
      `select l.*, r.requester_id from leases l left join usage_requests r on r.id = l.request_id where l.id = $1 for update of l`,
      [leaseId],
    );
    const lease = result.rows[0];
    if (!lease) throw notFound('貸出が見つかりません');
    if (lease.status !== 'active') throw conflict('有効な貸出ではありません');
    if (user.role !== 'admin' && lease.requester_id !== user.id) throw forbidden('返却できるのは申請者または基盤管理者です');
    if (!(await finishLease(client, leaseId, 'returned'))) return false;
    if (lease.request_id) {
      await client.query(`update usage_requests set status='returned', returned_at=now() where id=$1`, [lease.request_id]);
    }
    await writeAudit(client, {
      actorId: user.id, actorName: user.name, actorRole: user.role,
      action: 'lease.returned', targetType: 'lease', targetId: leaseId,
      detail: { leaseNo: lease.lease_no, reason },
    });
    return true;
  });
  if (!returned) throw conflict('有効な貸出ではありません');
}

export async function revokeLease(pool: DbPool, user: SessionUser, leaseId: string, reason: string): Promise<void> {
  if (!can(user.role, 'kill')) throw forbidden('鍵の失効を実行できるのは基盤管理者またはセキュリティ担当です');
  const revoked = await withTransaction(pool, async (client) => {
    const result = await client.query(`select * from leases where id = $1 for update`, [leaseId]);
    const lease = result.rows[0];
    if (!lease) throw notFound('貸出が見つかりません');
    if (lease.status !== 'active') throw conflict('有効な貸出ではありません');
    if (!(await finishLease(client, leaseId, 'revoked'))) return false;
    await writeAudit(client, {
      actorId: user.id, actorName: user.name, actorRole: user.role,
      action: 'lease.revoked', targetType: 'lease', targetId: leaseId,
      detail: { leaseNo: lease.lease_no, reason },
    });
    return true;
  });
  if (!revoked) throw conflict('有効な貸出ではありません');
}

export async function listLeases(pool: DbPool, user: SessionUser): Promise<LeaseView[]> {
  const params: unknown[] = [];
  let where = '';
  if (!seesAllRequests(user.role)) {
    params.push(user.id);
    where = `where r.requester_id = $1`;
  }
  const result = await pool.query(
    `select l.*, a.name as agent_name, ${LEASE_STATUS} as lease_status
       from leases l
       join agents a on a.id = l.agent_id
       left join usage_requests r on r.id = l.request_id
       ${where}
      order by l.issued_at desc limit 200`,
    params,
  );
  return result.rows.map((r) => ({
    id: r.id,
    leaseNo: r.lease_no,
    agentId: r.agent_id,
    agentName: r.agent_name,
    department: r.department,
    keyPrefix: r.key_prefix,
    issuedAt: iso(r.issued_at)!,
    expiresAt: iso(r.expires_at)!,
    status: r.lease_status,
  }));
}

/** 期限切れの貸出を「期限切れ」に更新する（読み取り時に実行）。 */
export async function expireLeases(pool: DbPool): Promise<number> {
  const result = await pool.query(
    `with updated as (
       update leases set status='expired' where status='active' and expires_at <= now() returning 1
     ) select count(*)::int as count from updated`,
  );
  return result.rows[0]?.count ?? 0;
}

export type { AgentRow };

import type { LeaseView, RiskLevel, SessionUser, UsageRequestView, UsageStatus } from '@agenthub/shared';
import { can } from '@agenthub/shared';
import type { DbClient, DbPool } from '../db';
import { withTransaction } from '../db';
import { writeAudit } from '../audit';
import { currentSubject } from '../identity';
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

// DBやAPIプロセスのタイムゾーンに依存せず、ロック待ち後の文開始時刻で判定する。
const JST_TODAY = `(statement_timestamp() at time zone 'Asia/Tokyo')::date`;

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
         (request_no, agent_id, requester_id, requester_name, department, purpose, period_start, period_end, status, requester_subject)
       select $1,$2,$3,$4,$5,$6,$7::date,$8::date,'pending',$9
        where $8::date >= ${JST_TODAY} returning id`,
      [requestNo, agent.id, user.id, user.name, input.department, input.purpose, input.periodStart, input.periodEnd, currentSubject()],
    );
    if (!inserted.rowCount) throw badRequest('利用期間の終了日が過去です');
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

interface RequestOwner {
  requester_id: string | null;
  requester_subject: string | null;
}

// 旧データはアカウントで照合。個人識別子がある場合は両方の一致を必須とする。
export function isRequester(row: RequestOwner, user: SessionUser): boolean {
  return row.requester_id === user.id && (row.requester_subject === null || row.requester_subject === currentSubject());
}

export function isSelfDecision(row: RequestOwner, user: SessionUser): boolean {
  return row.requester_id === user.id || (row.requester_subject !== null && row.requester_subject === currentSubject());
}

// 一覧を開いた順序にかかわらず、期限を過ぎた鍵を有効と表示しない。
const LEASE_STATUS = `case when l.status='active' and l.expires_at <= now() then 'expired' else l.status end`;

// r=利用申請、a=対象エージェント、l=発行履歴（失効済み・返却済み・旧方式を含む）。
// 一覧・主画面・発行処理で同じ条件を用い、申請者本人かどうかは別途判定する。
export const CLAIM_STATE_SQL = `case
  when l.id is not null then 'issued'
  when r.status <> 'approved' then null
  when a.status <> 'published' or r.approver_id is null or r.approver_id = r.requester_id then 'unavailable'
  when r.period_end < ${JST_TODAY} then 'expired'
  when r.period_start > ${JST_TODAY} then 'scheduled'
  else 'ready' end`;

const REQUEST_SELECT = `
  select r.*, a.name as agent_name, a.agent_id as agent_code, a.risk_level,
         ${CLAIM_STATE_SQL} as claim_state,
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
  if (!seesAllRequests(user.role)) {
    params.push(user.id, currentSubject());
    conditions.push(`r.requester_id = $${params.length - 1} and (r.requester_subject is null or r.requester_subject = $${params.length})`);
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
    isRequester: isRequester(r, user),
    isSelfDecision: isSelfDecision(r, user),
    canClaim: isRequester(r, user) && r.claim_state === 'ready',
    claimState: r.claim_state,
    cancellationReason: r.status === 'cancelled' ? (r.approver_id ? 'stopped' : 'withdrawn') : null,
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
  status: 'approved' | 'rejected';
}

/** 停止・廃止と同じくエージェントを先にロックしてから申請を更新する。 */
async function lockUsageRequest(client: DbClient, requestId: string) {
  const agent = await client.query<Pick<AgentRow, 'id' | 'name' | 'status' | 'risk_level'>>(
    `select a.id, a.name, a.status, a.risk_level from agents a
       join usage_requests r on r.agent_id=a.id where r.id=$1 for share of a`,
    [requestId],
  );
  if (!agent.rows[0]) throw notFound('利用申請が見つかりません');
  const request = await client.query(
    'select * from usage_requests where id=$1 and agent_id=$2 for update',
    [requestId, agent.rows[0].id],
  );
  if (!request.rows[0]) throw notFound('利用申請が見つかりません');
  return { agent: agent.rows[0], request: request.rows[0] };
}

export async function decideUsageRequest(
  pool: DbPool,
  user: SessionUser,
  requestId: string,
  decision: 'approved' | 'rejected',
  comment: string,
): Promise<DecisionOutcome> {
  return withTransaction(pool, async (client) => {
    const { agent, request } = await lockUsageRequest(client, requestId);
    if (isSelfDecision(request, user)) throw forbidden('自分の利用申請は承認・却下できません');
    if (user.role !== 'admin') {
      if (user.role !== 'approver') throw forbidden('利用申請を判断できるのは承認者または基盤管理者です');
      if (agent.risk_level >= 2) throw forbidden('L2以上の利用申請を判断できるのは基盤管理者だけです');
    }
    if (request.status !== 'pending') throw conflict('承認待ちの申請ではありません');
    if (decision === 'approved' && agent.status !== 'published') {
      throw conflict('停止中または公開終了のエージェントは承認できません');
    }
    const updated = await client.query(
      `update usage_requests set status=$1, approver_id=$2, approver_name=$3, comment=$4, decided_at=statement_timestamp()
        where id=$5 and ($1 = 'rejected' or period_end >= ${JST_TODAY})`,
      [decision, user.id, user.name, comment, requestId],
    );
    if (!updated.rowCount) throw badRequest('利用期間の終了日が過去です');
    await writeAudit(client, {
      actorId: user.id, actorName: user.name, actorRole: user.role,
      action: decision === 'approved' ? 'request.approved' : 'request.rejected',
      targetType: 'usage_request', targetId: requestId,
      detail: { requestNo: request.request_no, comment },
    });
    return { requestId, status: decision };
  });
}

export async function withdrawUsageRequest(
  pool: DbPool,
  user: SessionUser,
  requestId: string,
): Promise<{ requestId: string; status: 'cancelled' }> {
  return withTransaction(pool, async (client) => {
    const { request } = await lockUsageRequest(client, requestId);
    if (!isRequester(request, user)) throw forbidden('取り下げできるのは申請者本人だけです');
    if (request.status !== 'pending') throw conflict('承認待ちの申請だけ取り下げできます');
    await client.query(`update usage_requests set status='cancelled' where id=$1`, [requestId]);
    await writeAudit(client, {
      actorId: user.id, actorName: user.name, actorRole: user.role,
      action: 'request.withdrawn', targetType: 'usage_request', targetId: requestId,
      detail: { requestNo: request.request_no },
    });
    return { requestId, status: 'cancelled' };
  });
}

/** 停止・廃止のトランザクション内で対象行をロックした後に呼ぶ。再開しても発行権を復活させない。 */
export async function cancelUnclaimedRequests(client: DbClient, agentIds: string[]): Promise<number> {
  const result = await client.query(
    `update usage_requests r set status='cancelled'
      where r.agent_id = any($1::uuid[]) and r.status='approved'
        and not exists (select 1 from leases l where l.request_id=r.id)`,
    [agentIds],
  );
  return result.rowCount ?? 0;
}

/** 平文は申請者の初回受取応答だけに含める。 */
export async function claimUsageRequest(
  pool: DbPool,
  user: SessionUser,
  requestId: string,
): Promise<{ plainKey: string; lease: LeaseView }> {
  return withTransaction(pool, async (client) => {
    const { agent, request } = await lockUsageRequest(client, requestId);
    if (!isRequester(request, user)) throw forbidden('鍵を受け取れるのは申請者本人だけです');
    if (request.status !== 'approved') throw conflict('承認済みの申請だけ鍵を受け取れます');

    // 行ロック取得後の別の文で、同時に先行した受取が作った貸出も確認する。
    // 終了日当日を丸一日含め、翌日の日本時間00:00ちょうどから無効とする。
    const plainKey = newLeaseKey();
    const leaseNo = await nextNo(client, 'lease_no_seq', 'LSE');
    const lease = await client.query<{ id: string; issued_at: Date; expires_at: Date }>(
      `insert into leases (lease_no, agent_id, request_id, department, key_hash, key_prefix, issued_at, expires_at, status)
       select $1, a.id, r.id, r.department, $2, $3, statement_timestamp(),
              (r.period_end + 1)::timestamp at time zone 'Asia/Tokyo', 'active'
         from usage_requests r join agents a on a.id=r.agent_id
         left join leases l on l.request_id=r.id
        where r.id=$4 and (${CLAIM_STATE_SQL})='ready'
       returning id, issued_at, expires_at`,
      [leaseNo, sha256(plainKey), plainKey.slice(0, 12), requestId],
    );
    const issued = lease.rows[0];
    if (!issued) throw conflict('発行済み、利用期間外、または利用できない申請です');
    await writeAudit(client, {
      actorId: user.id, actorName: user.name, actorRole: user.role,
      action: 'lease.issued', targetType: 'usage_request', targetId: requestId,
      detail: { requestNo: request.request_no, leaseNo, agentId: agent.id, expiresAt: issued.expires_at.toISOString() },
    });
    return {
      plainKey,
      lease: {
        id: issued.id,
        leaseNo,
        agentId: agent.id,
        agentName: agent.name,
        department: request.department,
        keyPrefix: plainKey.slice(0, 12),
        issuedAt: issued.issued_at.toISOString(),
        expiresAt: issued.expires_at.toISOString(),
        status: 'active',
      },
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
      `select l.*, r.requester_id, r.requester_subject from leases l
         left join usage_requests r on r.id = l.request_id where l.id = $1 for update of l`,
      [leaseId],
    );
    const lease = result.rows[0];
    if (!lease) throw notFound('貸出が見つかりません');
    if (lease.status !== 'active') throw conflict('有効な貸出ではありません');
    if (user.role !== 'admin' && !isRequester(lease, user)) throw forbidden('返却できるのは申請者または基盤管理者です');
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
    params.push(user.id, currentSubject());
    where = `where r.requester_id = $1 and (r.requester_subject is null or r.requester_subject = $2)`;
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

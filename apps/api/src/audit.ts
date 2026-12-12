import type { DbClient, DbPool } from './db';
import { currentSubject } from './identity';
import { canonicalJson, sha256 } from './security';

const AUDIT_DOMAIN = 'agenthub-audit-v1';
const GENESIS_HASH = 'GENESIS';

export interface AuditInput {
  actorId?: string | null;
  actorName: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  detail?: Record<string, unknown>;
  /** シードや移行で履歴時刻を再現する場合に指定する。 */
  at?: Date;
}

export interface AuditRecord {
  seq: number;
  at: Date;
  actorId: string | null;
  actorName: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

function digest(prevHash: string, payload: Record<string, unknown>): string {
  return sha256(`${AUDIT_DOMAIN}|${prevHash}|${canonicalJson(payload)}`);
}

/**
 * 監査ログを追記する。ハッシュの鎖で改ざんを検知できるようにする。
 * トランザクション内で advisory lock を取り、同時実行でも鎖が分岐しないようにする。
 */
export async function writeAudit(client: DbClient, input: AuditInput): Promise<AuditRecord> {
  await client.query(`select pg_advisory_xact_lock(hashtext('agenthub_audit_chain'))`);
  const subject = currentSubject();
  if (subject) input = { ...input, detail: { ...input.detail, accessSubject: subject } };
  const prev = await client.query<{ hash: string }>(`select hash from audit_logs order by seq desc limit 1`);
  const prevHash = prev.rows[0]?.hash ?? GENESIS_HASH;
  const at = input.at ?? new Date();
  const payload: Record<string, unknown> = {
    at: at.toISOString(),
    actorId: input.actorId ?? null,
    actorName: input.actorName,
    actorRole: input.actorRole,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    detail: input.detail ?? {},
  };
  const hash = digest(prevHash, payload);
  const inserted = await client.query<{ seq: string }>(
    `insert into audit_logs (at, actor_id, actor_name, actor_role, action, target_type, target_id, detail, prev_hash, hash)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning seq`,
    [
      at.toISOString(),
      input.actorId ?? null,
      input.actorName,
      input.actorRole,
      input.action,
      input.targetType,
      input.targetId,
      JSON.stringify(input.detail ?? {}),
      prevHash,
      hash,
    ],
  );
  return {
    seq: Number(inserted.rows[0].seq),
    at,
    actorId: input.actorId ?? null,
    actorName: input.actorName,
    actorRole: input.actorRole,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    detail: input.detail ?? {},
    prevHash,
    hash,
  };
}

export interface AuditVerifyResult {
  valid: boolean;
  count: number;
  firstInvalidSeq: number | null;
  checkedAt: string;
  expectedHead: string | null;
  actualHead: string | null;
  brokenReason: string | null;
}

/** 保存済みの監査ログを先頭から再計算して鎖の整合を確認する。 */
export async function verifyAuditChain(pool: DbPool): Promise<AuditVerifyResult> {
  const result = await pool.query(
    `select seq, at, actor_id, actor_name, actor_role, action, target_type, target_id, detail, prev_hash, hash
       from audit_logs order by seq asc`,
  );
  let prevHash = GENESIS_HASH;
  let count = 0;
  for (const row of result.rows) {
    const payload = {
      at: new Date(row.at).toISOString(),
      actorId: row.actor_id,
      actorName: row.actor_name,
      actorRole: row.actor_role,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      detail: row.detail,
    };
    const expected = digest(prevHash, payload);
    count += 1;
    if (row.prev_hash !== prevHash || row.hash !== expected) {
      return {
        valid: false,
        count,
        firstInvalidSeq: Number(row.seq),
        checkedAt: new Date().toISOString(),
        expectedHead: expected,
        actualHead: row.hash,
        brokenReason: row.prev_hash !== prevHash ? 'prev_hash mismatch' : 'hash mismatch',
      };
    }
    prevHash = row.hash;
  }
  return {
    valid: true,
    count,
    firstInvalidSeq: null,
    checkedAt: new Date().toISOString(),
    expectedHead: prevHash,
    actualHead: prevHash,
    brokenReason: null,
  };
}

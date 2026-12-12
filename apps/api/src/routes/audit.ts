import type { FastifyInstance } from 'fastify';
import { paginationSchema } from '@agenthub/shared';
import type { AppDeps } from '../app';
import { requireUser } from '../auth';
import { verifyAuditChain } from '../audit';
import { forbidden } from '../errors';
import { Role } from '@agenthub/shared';

const AUDIT_ROLES: Role[] = ['admin', 'auditor', 'security'];

export function canReadAudit(role: Role): boolean {
  return AUDIT_ROLES.includes(role);
}

function assertAuditRole(role: Role): void {
  if (!canReadAudit(role)) throw forbidden('監査ログを閲覧できるのは基盤管理者・監査担当・セキュリティ担当です');
}

function csvCell(value: unknown): string {
  const raw = value == null ? '' : String(value);
  // 表計算ソフトに先頭の数式を解釈させない。無加工のデータはJSONで取得できる。
  const text = /^[\s\p{Cc}]*[=+@-]/u.test(raw) ? "'" + raw : raw;
  return `"${text.replaceAll('"', '""')}"`;
}

export async function registerAuditRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/audit-logs', async (request) => {
    const user = requireUser(request);
    assertAuditRole(user.role);
    const query = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paginationSchema.parse(query);
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (query.targetType) {
      params.push(query.targetType);
      conditions.push(`target_type = $${params.length}`);
    }
    if (query.targetId) {
      params.push(query.targetId);
      conditions.push(`target_id = $${params.length}`);
    }
    const where = conditions.length ? `where ${conditions.join(' and ')}` : '';
    const total = await deps.pool.query<{ count: string }>(`select count(*)::text as count from audit_logs ${where}`, params);
    params.push(pageSize, (page - 1) * pageSize);
    const rows = await deps.pool.query(
      `select seq, at, actor_name, actor_role, action, target_type, target_id, detail, hash, prev_hash
         from audit_logs ${where} order by seq desc limit $${params.length - 1} offset $${params.length}`,
      params,
    );
    return {
      logs: rows.rows.map((r) => ({
        seq: Number(r.seq),
        at: new Date(r.at).toISOString(),
        actorName: r.actor_name,
        actorRole: r.actor_role,
        action: r.action,
        targetType: r.target_type,
        targetId: r.target_id,
        detail: r.detail,
        hash: r.hash,
        prevHash: r.prev_hash,
      })),
      total: Number(total.rows[0].count),
      page,
      pageSize,
    };
  });

  app.get('/api/audit-logs/verify', async (request) => {
    const user = requireUser(request);
    assertAuditRole(user.role);
    return { verification: await verifyAuditChain(deps.pool) };
  });

  app.get('/api/audit-logs/export', async (request, reply) => {
    const user = requireUser(request);
    assertAuditRole(user.role);
    const rows = await deps.pool.query(
      `select seq, at, actor_name, actor_role, action, target_type, target_id, detail, prev_hash, hash
         from audit_logs order by seq asc`,
    );
    if ((request.query as { format?: string }).format === 'json') {
      reply.header('content-disposition', `attachment; filename="agenthub-audit-${new Date().toISOString().slice(0, 10)}.json"`);
      return reply.type('application/json').send(rows.rows);
    }
    const lines = ['seq,at,actor_name,actor_role,action,target_type,target_id,detail,prev_hash,hash'];
    for (const r of rows.rows) {
      lines.push(
        [
          r.seq,
          new Date(r.at).toISOString(),
          r.actor_name,
          r.actor_role,
          r.action,
          r.target_type,
          r.target_id,
          JSON.stringify(r.detail),
          r.prev_hash,
          r.hash,
        ]
          .map(csvCell)
          .join(','),
      );
    }
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="agenthub-audit-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send('\uFEFF' + lines.join('\r\n'));
  });
}

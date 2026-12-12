import type { FastifyInstance } from 'fastify';
import { usageDecisionSchema, usageRequestSchema, type UsageStatus } from '@agenthub/shared';
import type { AppDeps } from '../app';
import { requireUser } from '../auth';
import {
  claimUsageRequest,
  createUsageRequest,
  decideUsageRequest,
  expireLeases,
  listLeases,
  listUsageRequests,
  returnLease,
  revokeLease,
  withdrawUsageRequest,
} from '../domain/requests';
import { z } from 'zod';

const returnSchema = z.object({ reason: z.string().max(500).default('') });

export async function registerRequestRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/usage-requests', async (request) => {
    const user = requireUser(request);
    const query = request.query as { status?: string };
    const requests = await listUsageRequests(deps.pool, user, query.status as UsageStatus | undefined);
    return { requests };
  });

  app.post('/api/usage-requests', async (request, reply) => {
    const user = requireUser(request);
    const input = usageRequestSchema.parse(request.body);
    const created = await createUsageRequest(deps.pool, user, input);
    return reply.code(201).send(created);
  });

  app.post('/api/usage-requests/:id/decision', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const body = usageDecisionSchema.parse(request.body);
    const result = await decideUsageRequest(deps.pool, user, id, body.decision, body.comment);
    return result;
  });

  app.post('/api/usage-requests/:id/claim', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    return claimUsageRequest(deps.pool, user, id);
  });

  app.post('/api/usage-requests/:id/withdraw', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    return withdrawUsageRequest(deps.pool, user, id);
  });

  app.get('/api/leases', async (request) => {
    const user = requireUser(request);
    await expireLeases(deps.pool);
    const leases = await listLeases(deps.pool, user);
    return { leases };
  });

  app.post('/api/leases/:id/return', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const body = returnSchema.parse(request.body ?? {});
    await returnLease(deps.pool, user, id, body.reason);
    return { ok: true };
  });

  app.post('/api/leases/:id/revoke', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const body = returnSchema.parse(request.body ?? {});
    await revokeLease(deps.pool, user, id, body.reason);
    return { ok: true };
  });
}

import type { FastifyInstance } from 'fastify';
import { agentDraftSchema, resumeSchema, reviewDecisionSchema, suspendSchema, type AgentStatus, type ReviewStepKey } from '@agenthub/shared';
import type { AppDeps } from '../app';
import { requireUser } from '../auth';
import {
  createAgent,
  decideReview,
  getAgentDetail,
  listAgents,
  resumeAgent,
  retireAgent,
  submitAgent,
  suspendAgents,
  updateAgent,
} from '../domain/agents';

export async function registerAgentRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/agents', async (request) => {
    const user = requireUser(request);
    const query = request.query as {
      view?: string;
      q?: string;
      status?: string;
      level?: string;
      ids?: string;
    };
    const view = (query.view ?? 'catalog') as 'catalog' | 'workshop' | 'review' | 'all' | 'operations';
    const agents = await listAgents(deps.pool, user, {
      view,
      q: query.q?.trim() || undefined,
      status: query.status as AgentStatus | undefined,
      level: query.level ? Number(query.level) : undefined,
    });
    return { agents, view };
  });

  app.post('/api/agents', async (request, reply) => {
    const user = requireUser(request);
    const input = agentDraftSchema.parse(request.body);
    const id = await createAgent(deps.pool, user, input);
    return reply.code(201).send({ id });
  });

  app.get('/api/agents/:id', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const agent = await getAgentDetail(deps.pool, id, user);
    return { agent };
  });

  app.put('/api/agents/:id', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const input = agentDraftSchema.parse(request.body);
    await updateAgent(deps.pool, user, id, input);
    const agent = await getAgentDetail(deps.pool, id, user);
    return { agent };
  });

  app.post('/api/agents/:id/submit', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const result = await submitAgent(deps.pool, user, id);
    const agent = await getAgentDetail(deps.pool, id, user);
    return { result, agent };
  });

  app.post('/api/agents/:id/reviews/:stepKey/decision', async (request) => {
    const user = requireUser(request);
    const { id, stepKey } = request.params as { id: string; stepKey: string };
    const body = reviewDecisionSchema.parse(request.body);
    const result = await decideReview(deps.pool, user, id, stepKey as ReviewStepKey, body.decision, body.comment);
    // 差し戻し後は審査者に閲覧権限がない場合があるため、判断結果だけを返す。
    return { result };
  });

  app.post('/api/agents/:id/suspend', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const body = suspendSchema.parse(request.body);
    const result = await suspendAgents(deps.pool, user, id, body.scope, body.reason);
    return { result };
  });

  app.post('/api/agents/:id/resume', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const body = resumeSchema.parse(request.body);
    await resumeAgent(deps.pool, user, id, body.reason);
    return { ok: true };
  });

  app.post('/api/agents/:id/retire', async (request) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    const body = resumeSchema.parse(request.body);
    await retireAgent(deps.pool, user, id, body.reason);
    return { ok: true };
  });
}

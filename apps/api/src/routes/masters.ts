import type { FastifyInstance } from 'fastify';
import { DEPARTMENTS, GUARDS, SCOPES, TEMPLATES } from '@agenthub/shared';
import type { AppDeps } from '../app';
import { requireUser } from '../auth';
import { loadMasters } from '../domain/agents';

export async function registerMasterRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/masters', async (request) => {
    requireUser(request);
    const masters = await loadMasters(deps.pool);
    return {
      tools: masters.tools,
      knowledge: masters.knowledge,
      models: masters.models,
      departments: DEPARTMENTS,
      templates: TEMPLATES,
      scopes: SCOPES,
      guards: GUARDS,
    };
  });
}

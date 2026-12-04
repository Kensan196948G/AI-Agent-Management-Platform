import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app';
import { requireUser } from '../auth';
import { getDashboard } from '../domain/dashboard';

export async function registerDashboardRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/dashboard', async (request) => {
    const user = requireUser(request);
    const dashboard = await getDashboard(deps.pool, user);
    return { dashboard };
  });
}

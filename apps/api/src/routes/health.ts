import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app';

export async function registerHealthRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/health', async (_request, reply) => {
    const time = new Date().toISOString();
    try {
      const result = await deps.pool.query<{ now: Date }>('select now() as now');
      return reply.send({
        status: 'ok',
        db: 'ok',
        dbTime: new Date(result.rows[0].now).toISOString(),
        version: '0.1.0',
        time,
      });
    } catch (error) {
      return reply.code(503).send({
        status: 'degraded',
        db: 'error',
        message: error instanceof Error ? error.message : 'database error',
        time,
      });
    }
  });
}

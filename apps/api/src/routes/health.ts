import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../app';
import { config } from '../config';

export async function registerHealthRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/api/health', async (_request, reply) => {
    const time = new Date().toISOString();
    // テストや運用で切り替えられるよう、登録時ではなく要求ごとに読む。
    const mode = config.appMode;
    try {
      const result = await deps.pool.query<{ now: Date }>('select now() as now');
      return reply.send({
        status: 'ok',
        db: 'ok',
        dbTime: new Date(result.rows[0].now).toISOString(),
        version: '0.1.0',
        mode,
        time,
      });
    } catch (error) {
      // 本番では接続先・ユーザー名などを含みうる内部のエラー文を公開しない。
      const message =
        mode === 'production'
          ? 'データベースに接続できません'
          : error instanceof Error
            ? error.message
            : 'database error';
      return reply.code(503).send({
        status: 'degraded',
        db: 'error',
        message,
        time,
      });
    }
  });
}

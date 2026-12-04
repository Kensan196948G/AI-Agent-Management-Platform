import { buildApp } from './app';
import { config } from './config';
import { createPool } from './db';
import { productionProblems } from './production-guard';

async function main(): Promise<void> {
  const pool = createPool('app');
  if (config.appMode === 'production') {
    const problems = await productionProblems(pool, process.env);
    if (problems.length > 0) {
      await pool.end();
      throw new Error(`本番モードで起動できません:\n- ${problems.join('\n- ')}`);
    }
  }
  const app = await buildApp({ pool });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`Agent Hub API listening on http://${config.host}:${config.port}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

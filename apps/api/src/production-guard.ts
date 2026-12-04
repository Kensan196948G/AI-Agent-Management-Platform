import type { DbPool } from './db';

/** デモ・テスト用のDB。本番モードでは接続を拒否する。 */
export const NON_PRODUCTION_DATABASES: readonly string[] = ['agenthub_mvp', 'agenthub_test'];

export interface ProductionEnv {
  PORT?: string;
  CORS_ORIGINS?: string;
  CORS_ORIGIN_SUFFIX?: string;
  DATABASE_URL?: string;
  PGDATABASE?: string;
}

/**
 * 本番モード（APP_MODE=production）で起動してよいかを確かめる。問題があれば理由の一覧を返す。
 * 既定値はステージング向けのため、本番では設定の明示を必須にし、デモDB・デモアカウントへの接続を拒否する。
 */
export async function productionProblems(pool: DbPool, env: ProductionEnv): Promise<string[]> {
  const problems: string[] = [];
  if (!env.PORT) problems.push('PORT を明示してください（既定値はステージングと同じ）');
  if (!env.CORS_ORIGINS) problems.push('CORS_ORIGINS を本番の公開URLで明示してください');
  if (env.CORS_ORIGIN_SUFFIX) problems.push('本番では CORS_ORIGIN_SUFFIX を設定しないでください（接尾辞一致は他サイトも許可しうる）');
  if (!env.DATABASE_URL && !env.PGDATABASE) problems.push('本番DB（DATABASE_URL または PGDATABASE）を明示してください');

  const database = (await pool.query<{ current_database: string }>('select current_database()')).rows[0]
    .current_database;
  if (NON_PRODUCTION_DATABASES.includes(database)) problems.push(`デモ・テスト用DBには本番モードで接続しません: ${database}`);
  const demoUsers = await pool.query<{ count: string }>(`select count(*)::text as count from app_users where is_demo`);
  if (Number(demoUsers.rows[0].count) > 0) {
    problems.push('デモ用アカウント（共通PIN）が残っています。本番DBは db:bootstrap-prod で初期化してください');
  }
  return problems;
}

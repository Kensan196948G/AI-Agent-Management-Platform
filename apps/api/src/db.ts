import pg from 'pg';
import { dbSettings, type DbSettings } from './config';

// date型は文字列のまま扱う。Dateに変換すると、UTCより進んだタイムゾーンで前日にずれる。
pg.types.setTypeParser(pg.types.builtins.DATE, (value: string) => value);

export type DbPool = pg.Pool;
export type DbClient = pg.PoolClient;

export function createPool(target: 'app' | 'test' = 'app', settings?: DbSettings): DbPool {
  const base = settings ?? dbSettings(target);
  const pool = new pg.Pool({ ...base, max: 10, idleTimeoutMillis: 10_000 });
  pool.on('error', (err) => {
    // アイドル接続のエラーでプロセスを落とさない。呼び出し側はクエリ失敗として扱う。
    console.error('[db] idle client error', err.message);
  });
  return pool;
}

export async function withTransaction<T>(pool: DbPool, fn: (client: DbClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      /* rollback failure is secondary */
    }
    throw error;
  } finally {
    client.release();
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
}

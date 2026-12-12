import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { dbSettings } from '../src/config';
import { withTransaction, type DbPool } from '../src/db';

/** テストごとに空の名前空間を作る。既存スキーマの初期化や後始末のための削除はしない。 */
export async function isolatedPool(): Promise<DbPool> {
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const settings = dbSettings('test');
  // 接続URLの options による search_path の上書きを防ぐ。
  if (settings.connectionString && new URL(settings.connectionString).searchParams.has('options')) {
    throw new Error('テスト用接続で options は指定できません');
  }
  const pool = new pg.Pool({ ...settings, options: '-c search_path=' + schema });
  try {
    await withTransaction(pool, async (client) => {
      const { rows } = await client.query("select current_database() as db, current_setting('search_path') as path");
      if (rows[0].db !== 'agenthub_test' || rows[0].path !== schema) {
        throw new Error('テスト専用DBまたは分離スキーマを確認できません');
      }
      await client.query(`create schema ${schema}`);
      const dir = path.resolve(process.cwd(), 'db/migrations');
      for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
        await client.query(fs.readFileSync(path.join(dir, file), 'utf8'));
      }
    });
    return pool;
  } catch (error) {
    await pool.end();
    throw error;
  }
}

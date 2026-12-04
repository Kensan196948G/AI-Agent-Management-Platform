import fs from 'node:fs';
import path from 'node:path';
import { createPool } from '../src/db';

export default async function globalSetup(): Promise<void> {
  const pool = createPool('test');
  const client = await pool.connect();
  try {
    await client.query(`create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())`);
    const dir = path.resolve(process.cwd(), 'db/migrations');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      const applied = await client.query(`select 1 from schema_migrations where version = $1`, [file]);
      if (applied.rowCount) continue;
      await client.query('begin');
      await client.query(fs.readFileSync(path.join(dir, file), 'utf8'));
      await client.query(`insert into schema_migrations (version) values ($1)`, [file]);
      await client.query('commit');
    }
  } finally {
    client.release();
    await pool.end();
  }
}

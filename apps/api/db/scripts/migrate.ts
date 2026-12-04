import fs from 'node:fs';
import path from 'node:path';
import { createPool, withTransaction } from '../../src/db';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'db/migrations');

async function main(): Promise<void> {
  const target = process.argv.includes('--test') ? 'test' : 'app';
  const pool = createPool(target);
  const client = await pool.connect();
  try {
    await client.query(`
      create table if not exists schema_migrations (
        version text primary key,
        applied_at timestamptz not null default now()
      )`);
    const applied = new Set(
      (await client.query<{ version: string }>(`select version from schema_migrations`)).rows.map((r) => r.version),
    );
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    let count = 0;
    for (const file of files) {
      if (applied.has(file)) {
        console.log(`skip  ${file}`);
        continue;
      }
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query(`insert into schema_migrations (version) values ($1)`, [file]);
        await client.query('commit');
        console.log(`apply ${file}`);
        count += 1;
      } catch (error) {
        await client.query('rollback');
        throw new Error(`migration failed: ${file}: ${(error as Error).message}`);
      }
    }
    console.log(`migrations complete: ${count} applied, ${files.length} total (target=${target})`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

export { withTransaction };

/** 専用DBの再現性確認。migrate → seed 後に実行する。 */
import { verifyAuditChain } from '../../src/audit';
import { createPool } from '../../src/db';
import { config } from '../../src/config';

async function main(): Promise<void> {
  const pool = createPool('app');
  try {
    const db = await pool.query<{ current_database: string; version: string }>(
      `select current_database(), version()`,
    );
    const migrations = await pool.query<{ version: string; applied_at: Date }>(
      `select version, applied_at from schema_migrations order by version`,
    );
    const counts = await pool.query(
      `select
         (select count(*) from app_users)::int as users,
         (select count(*) from tools)::int as tools,
         (select count(*) from knowledge_sources)::int as knowledge,
         (select count(*) from ai_models)::int as models,
         (select count(*) from agents)::int as agents,
         (select count(*) from review_steps)::int as review_steps,
         (select count(*) from review_decisions)::int as review_decisions,
         (select count(*) from usage_requests)::int as usage_requests,
         (select count(*) from leases)::int as leases,
         (select count(*) from audit_logs)::int as audit_logs`,
    );
    const integrity = await pool.query(
      `select
         (select count(*) from agents where status = 'published' and agent_id is null)::int as published_without_code,
         (select count(*) from agents where status = 'in_review' and version is null)::int as invalid_version,
         (select count(*) from review_steps rs
            where rs.status = 'current'
              and not exists (select 1 from agents a where a.id = rs.agent_id and a.version = rs.agent_version)
         )::int as orphan_current_steps`,
    );
    const verification = await verifyAuditChain(pool);
    const problems: string[] = [];
    if (integrity.rows[0].published_without_code > 0) problems.push('published agent without agent_id');
    if (migrations.rows.length === 0) problems.push('no migrations applied');
    // 本番（APP_MODE=production）はデモデータを入れないため、エージェント0件を問題にしない。
    if (counts.rows[0].agents === 0 && config.appMode !== 'production') problems.push('no agents seeded');
    if (!verification.valid) problems.push(`audit chain broken at seq ${verification.firstInvalidSeq}`);

    const report = {
      checkedAt: new Date().toISOString(),
      database: db.rows[0].current_database,
      serverVersion: db.rows[0].version.split(',')[0],
      migrations: migrations.rows.map((m) => m.version),
      counts: counts.rows[0],
      integrity: integrity.rows[0],
      auditChain: verification,
      problems,
      ok: problems.length === 0,
    };
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

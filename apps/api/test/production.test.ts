import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import { productionProblems } from '../src/production-guard';
import { config, parseAppMode } from '../src/config';
import type { DbPool } from '../src/db';
import { BootstrapError, bootstrapProd, parsePinFileArg } from '../db/scripts/bootstrap-prod';
import { createTestContext, login, resetDatabase, type TestContext } from './helpers';

let ctx: TestContext;
const originalMode = config.appMode;
let tmpDir: string;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  config.appMode = originalMode;
  await ctx.app.close();
  await ctx.pool.end();
});
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenthub-bootstrap-'));
});
afterEach(() => {
  config.appMode = originalMode;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** DBへの問い合わせが必ず失敗する接続プール（内部エラー文を含む）。 */
function failingPool(): DbPool {
  const fail = () => Promise.reject(new Error('connect ECONNREFUSED internal-secret-detail user=agenthub'));
  return { query: fail, connect: fail, end: () => Promise.resolve(), on: () => undefined } as unknown as DbPool;
}

async function truncateAll(pool: DbPool): Promise<void> {
  await pool.query(`truncate table audit_logs, leases, usage_requests, review_decisions, review_steps,
    sandbox_tests, auto_checks, agent_guards, agent_tools, agent_knowledge, agents, sessions,
    app_users, tools, knowledge_sources, ai_models restart identity cascade`);
}

async function count(table: string): Promise<number> {
  const result = await ctx.pool.query<{ count: string }>(`select count(*)::text as count from ${table}`);
  return Number(result.rows[0].count);
}

describe('APP_MODE', () => {
  it('未設定は demo、不正な値は拒否する', () => {
    expect(parseAppMode(undefined)).toBe('demo');
    expect(parseAppMode('')).toBe('demo');
    expect(parseAppMode('production')).toBe('production');
    expect(() => parseAppMode('prod')).toThrow();
  });
});

describe('本番モードの公開API', () => {
  it('health: 本番ではDBエラーの内部文言を返さない', async () => {
    const app = await buildApp({ pool: failingPool(), logger: false });
    try {
      config.appMode = 'production';
      const prod = await app.inject({ method: 'GET', url: '/api/health' });
      expect(prod.statusCode).toBe(503);
      expect(prod.body).not.toContain('internal-secret-detail');
      expect(prod.body).not.toContain('ECONNREFUSED');
      expect(prod.json().message).toBe('データベースに接続できません');

      config.appMode = 'demo';
      const demo = await app.inject({ method: 'GET', url: '/api/health' });
      expect(demo.statusCode).toBe(503);
      expect(demo.json().message).toContain('internal-secret-detail');
    } finally {
      await app.close();
    }
  });

  it('health: 成功時に動作モードを返す', async () => {
    config.appMode = 'production';
    const response = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json().mode).toBe('production');
  });

  it('demo-users: 本番では demo=false と配布PINの案内を返す', async () => {
    await resetDatabase(ctx.pool);
    config.appMode = 'production';
    const prod = await ctx.app.inject({ method: 'GET', url: '/api/auth/demo-users' });
    expect(prod.statusCode).toBe(200);
    const body = prod.json();
    expect(body.demo).toBe(false);
    expect(body.hint).toBe('PINは管理者から配布されたものを使用してください');
    expect(body.hint).not.toContain('デモ');
    expect(body.users.length).toBe(6);

    config.appMode = 'demo';
    const demo = (await ctx.app.inject({ method: 'GET', url: '/api/auth/demo-users' })).json();
    expect(demo.demo).toBe(true);
    expect(demo.hint).toContain('デモ用PIN');
  });
});

describe('本番初期化（bootstrap-prod）', () => {
  it('--pin-file の解析', () => {
    expect(parsePinFileArg(['--pin-file', '/x/pins.txt'])).toBe('/x/pins.txt');
    expect(parsePinFileArg(['--pin-file=/x/pins.txt'])).toBe('/x/pins.txt');
    expect(parsePinFileArg(['--pin-file'])).toBeUndefined();
    expect(parsePinFileArg([])).toBeUndefined();
  });

  it('--pin-file が無ければ中止する', async () => {
    await truncateAll(ctx.pool);
    await expect(bootstrapProd({ pool: ctx.pool, pinFile: undefined, forbiddenDatabases: [] })).rejects.toBeInstanceOf(
      BootstrapError,
    );
    expect(await count('app_users')).toBe(0);
  });

  it('デモ・テスト用DB名では拒否する', async () => {
    await truncateAll(ctx.pool);
    const pinFile = path.join(tmpDir, 'pins.txt');
    // 既定の禁止リスト（agenthub_mvp / agenthub_test）を使う。
    await expect(bootstrapProd({ pool: ctx.pool, pinFile })).rejects.toThrow(/agenthub_test/);
    expect(fs.existsSync(pinFile)).toBe(false);
    expect(await count('app_users')).toBe(0);
    expect(await count('tools')).toBe(0);
    expect(await count('audit_logs')).toBe(0);
  });

  it('利用者が既に居れば何もしない', async () => {
    await resetDatabase(ctx.pool);
    const before = { users: await count('app_users'), tools: await count('tools'), audits: await count('audit_logs') };
    const pinFile = path.join(tmpDir, 'pins.txt');
    const result = await bootstrapProd({ pool: ctx.pool, pinFile, forbiddenDatabases: ['agenthub_mvp'] });
    expect(result.status).toBe('skipped');
    expect(fs.existsSync(pinFile)).toBe(false);
    expect(await count('app_users')).toBe(before.users);
    expect(await count('tools')).toBe(before.tools);
    expect(await count('audit_logs')).toBe(before.audits);
  });

  it('PINファイルが既に存在すれば上書きせず中止する', async () => {
    await truncateAll(ctx.pool);
    const pinFile = path.join(tmpDir, 'pins.txt');
    fs.writeFileSync(pinFile, 'keep-me\n');
    await expect(bootstrapProd({ pool: ctx.pool, pinFile, forbiddenDatabases: ['agenthub_mvp'] })).rejects.toThrow(
      /既に存在/,
    );
    expect(fs.readFileSync(pinFile, 'utf8')).toBe('keep-me\n');
    expect(await count('app_users')).toBe(0);
    expect(await count('tools')).toBe(0);
    expect(await count('audit_logs')).toBe(0);
  });

  it('6ロールを乱数PINで作成し、そのPINでログインできる', async () => {
    await truncateAll(ctx.pool);
    const logSpy = vi.spyOn(console, 'log');
    const errorSpy = vi.spyOn(console, 'error');
    const pinFile = path.join(tmpDir, 'pins.txt');
    const result = await bootstrapProd({ pool: ctx.pool, pinFile, forbiddenDatabases: ['agenthub_mvp'] });
    expect(result).toMatchObject({ status: 'created', users: 6, tools: 18, knowledge: 6, models: 3 });

    expect(fs.statSync(pinFile).mode & 0o777).toBe(0o600);
    const pins = new Map(
      fs
        .readFileSync(pinFile, 'utf8')
        .split('\n')
        .filter((line) => line && !line.startsWith('#'))
        .map((line) => {
          const [loginId, , , pin] = line.split('\t');
          return [loginId, pin] as const;
        }),
    );
    expect([...pins.keys()].sort()).toEqual(['admin', 'approver', 'auditor', 'developer', 'security', 'user']);
    for (const pin of pins.values()) {
      expect(pin).toMatch(/^\d{4}$/);
      expect(pin).not.toBe('1234');
    }

    const users = await ctx.pool.query<{ role: string; is_demo: boolean }>(`select role, is_demo from app_users`);
    expect(users.rows.map((r) => r.role).sort()).toEqual(['admin', 'approver', 'auditor', 'developer', 'security', 'user']);
    expect(users.rows.every((r) => r.is_demo === false)).toBe(true);
    expect(await count('tools')).toBe(18);
    expect(await count('knowledge_sources')).toBe(6);
    expect(await count('ai_models')).toBe(3);
    expect(await count('agents')).toBe(0);
    expect(await count('usage_requests')).toBe(0);
    expect(await count('leases')).toBe(0);

    const audits = await ctx.pool.query<{ action: string; detail: Record<string, unknown> }>(
      `select action, detail from audit_logs`,
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0].action).toBe('system.bootstrap');
    const auditText = JSON.stringify(audits.rows[0].detail);
    for (const pin of pins.values()) expect(auditText).not.toContain(`"${pin}"`);

    const printed = [...logSpy.mock.calls, ...errorSpy.mock.calls].flat().map(String).join('\n');
    for (const pin of pins.values()) expect(printed).not.toContain(pin);

    // 配布PINでログインでき、デモ共通PINでは入れない。
    for (const [loginId, pin] of pins) {
      expect(await login(ctx.app, loginId, pin)).toMatch(/=/);
    }
    const demoPin = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login: 'admin', pin: '1234' },
    });
    expect(demoPin.statusCode).toBe(401);

    // 2回目は何もしない（冪等）。
    const second = await bootstrapProd({
      pool: ctx.pool,
      pinFile: path.join(tmpDir, 'pins-2.txt'),
      forbiddenDatabases: ['agenthub_mvp'],
    });
    expect(second.status).toBe('skipped');
    expect(fs.existsSync(path.join(tmpDir, 'pins-2.txt'))).toBe(false);
    expect(await count('app_users')).toBe(6);
  });
});

describe('本番の安全確認（追加）', () => {
  it('PINファイルは相対パスとリポジトリ内を拒否する', async () => {
    await expect(bootstrapProd({ pool: ctx.pool, pinFile: 'pins.txt', forbiddenDatabases: [] })).rejects.toThrow(/絶対パス/);
    const inside = path.resolve(process.cwd(), 'pins-should-not-exist.txt');
    await expect(bootstrapProd({ pool: ctx.pool, pinFile: inside, forbiddenDatabases: [] })).rejects.toThrow(/リポジトリ/);
    expect(fs.existsSync(inside)).toBe(false);
  });

  it('本番モードの起動確認は、設定漏れ・テスト用DB・デモアカウントを問題にする', async () => {
    const missing = await productionProblems(ctx.pool, {});
    expect(missing.join('\n')).toMatch(/PORT/);
    expect(missing.join('\n')).toMatch(/CORS_ORIGINS/);
    expect(missing.join('\n')).toMatch(/本番DB/);
    expect(missing.join('\n')).toMatch(/agenthub_test/);
    const suffix = await productionProblems(ctx.pool, { PORT: '19850', CORS_ORIGINS: 'https://x', CORS_ORIGIN_SUFFIX: '.workers.dev', PGDATABASE: 'p' });
    expect(suffix.join('\n')).toMatch(/CORS_ORIGIN_SUFFIX/);
    await ctx.pool.query(`update app_users set is_demo = true where login = 'admin'`);
    const demo = await productionProblems(ctx.pool, { PORT: '19850', CORS_ORIGINS: 'https://x', PGDATABASE: 'p' });
    expect(demo.join('\n')).toMatch(/デモ用アカウント/);
  });
});


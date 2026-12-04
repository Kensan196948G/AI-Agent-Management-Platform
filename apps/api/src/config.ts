import path from 'node:path';
import fs from 'node:fs';
import dotenv from 'dotenv';

/** リポジトリ直下の .env（無ければカレントの .env）を読み込む。 */
function loadEnv(): void {
  const rootEnv = path.resolve(process.cwd(), '../../.env');
  const localEnv = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(rootEnv)) dotenv.config({ path: rootEnv });
  if (fs.existsSync(localEnv)) dotenv.config({ path: localEnv, override: false });
}

loadEnv();

export type AppMode = 'demo' | 'production';

/** 動作モード。未設定は demo（ステージング・検証用の既定）。綴り違いで demo に落ちないよう不正値は拒否する。 */
export function parseAppMode(value: string | undefined): AppMode {
  if (value === undefined || value === '') return 'demo';
  if (value === 'demo' || value === 'production') return value;
  throw new Error(`APP_MODE must be "demo" or "production": ${value}`);
}

export const config = {
  appMode: parseAppMode(process.env.APP_MODE) as AppMode,
  port: Number(process.env.PORT ?? 19750),
  host: process.env.HOST ?? '127.0.0.1',
  nodeEnv: process.env.NODE_ENV ?? 'development',
  sessionSecret: process.env.SESSION_SECRET ?? 'dev-only-secret-change-me-please-32chars',
  sessionTtlHours: Number(process.env.SESSION_TTL_HOURS ?? 12),
  loginRateLimitMax: Number(process.env.LOGIN_RATE_LIMIT_MAX ?? 10),
  cookieSecure: process.env.COOKIE_SECURE === '1',
  corsOrigins: (process.env.CORS_ORIGINS ?? 'http://127.0.0.1:19751,http://localhost:19751,http://127.0.0.1:19752,http://localhost:19752,http://127.0.0.1:4173,http://localhost:4173,https://agenthub-mvp.mirai-dx-platform.com,https://agenthub-console.mirai-dx-platform.com')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  corsOriginSuffix: process.env.CORS_ORIGIN_SUFFIX ?? '',
  logLevel: process.env.LOG_LEVEL ?? 'info',
  /** 監査ログのハッシュ鎖を検証するための秘密ではないドメイン分離子。 */
  auditDomain: 'agenthub-audit-v1',
};

export interface DbSettings {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
}

/** ローカルは Unix ソケット（peer認証）、CI は TEST_DATABASE_URL / DATABASE_URL を使う。 */
export function dbSettings(target: 'app' | 'test' = 'app', env: NodeJS.ProcessEnv = process.env): DbSettings {
  const url = target === 'test' ? env.TEST_DATABASE_URL : env.DATABASE_URL;
  if (url) return { connectionString: url };
  const database =
    target === 'test'
      ? env.TEST_PGDATABASE ?? 'agenthub_test'
      : env.PGDATABASE ?? 'agenthub_mvp';
  return {
    host: env.PGHOST ?? '/var/run/postgresql',
    port: Number(env.PGPORT ?? 5432),
    database,
    user: env.PGUSER ?? process.env.USER,
    password: env.PGPASSWORD,
  };
}

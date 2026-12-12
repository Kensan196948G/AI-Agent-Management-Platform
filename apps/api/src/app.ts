import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import type { DbPool } from './db';
import { config } from './config';
import { accessConfig, accessVerifier, withIdentity } from './identity';
import { ApiError } from './errors';
import { SESSION_COOKIE, loadSession } from './auth';
import { registerAuthRoutes } from './routes/auth';
import { registerAgentRoutes } from './routes/agents';
import { registerRequestRoutes } from './routes/requests';
import { registerDashboardRoutes } from './routes/dashboard';
import { registerAuditRoutes } from './routes/audit';
import { registerMasterRoutes } from './routes/masters';
import { registerHealthRoutes } from './routes/health';
import { registerSampleRoutes } from './routes/sample';

function isAllowedOrigin(origin: string): boolean {
  if (config.corsOrigins.includes(origin)) return true;
  if (!config.corsOriginSuffix) return false;
  try {
    return new URL(origin).hostname.endsWith(config.corsOriginSuffix);
  } catch {
    return false;
  }
}

export interface AppDeps {
  pool: DbPool;
  logger?: boolean;
  /**
   * Cloudflare Workers では処理中に時計が進まないため、プラグイン起動の待ち時間判定が誤って時間切れになる。
   * Workers から呼ぶときだけ 0（判定なし）を渡す。
   */
  pluginTimeout?: number;
}

const PUBLIC_PATHS = ['/api/health', '/api/auth/login', '/api/auth/demo-users'];

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.logger === false ? false : { level: config.logLevel },
    trustProxy: true,
    bodyLimit: 512 * 1024,
    ...(deps.pluginTimeout === undefined ? {} : { pluginTimeout: deps.pluginTimeout }),
  });

  await app.register(cookie);
  await app.register(cors, {
    origin: (origin, callback) => {
      callback(null, !origin || isAllowedOrigin(origin));
    },
    credentials: true,
  });
  await app.register(rateLimit, { global: false });

  // Cloudflare Tunnel は本文なしPOSTに application/octet-stream を付与する。
  // 空ボディだけ受け付け、中身がある場合は明示的に拒否する。
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => {
    const buffer = body as Buffer;
    if (buffer.length === 0) {
      done(null, {});
      return;
    }
    done(new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'このContent-Typeでは本文を受け付けません'), undefined);
  });

  if (config.appMode === 'production') {
    const verifyAccess = accessVerifier(accessConfig());
    app.addHook('onRequest', (request, _reply, done) => {
      if (request.url.split('?')[0] === '/api/health') return done();
      const jwt = request.headers['cf-access-jwt-assertion'];
      const deny = () => done(new ApiError(401, 'UNAUTHORIZED', 'Accessでの個人認証が必要です'));
      if (typeof jwt !== 'string') return deny();
      void verifyAccess(jwt).then(identity => withIdentity(identity, done), deny);
    });
  }

  // 認証: セッションCookieを検証して request.user を埋める。
  app.addHook('onRequest', async (request) => {
    if (PUBLIC_PATHS.some((path) => request.url.startsWith(path))) return;
    const token = request.cookies[SESSION_COOKIE];
    if (!token) return;
    const user = await loadSession(deps.pool, token);
    if (user) request.user = user;
  });

  app.addHook('preHandler', async (request) => {
    if (PUBLIC_PATHS.some((path) => request.url.startsWith(path))) return;
    if (!request.user) {
      throw new ApiError(401, 'UNAUTHORIZED', 'ログインが必要です');
    }
  });

  // CSRF対策: 状態変更リクエストの Origin を許可リストで確認する（Cookie認証のため）。
  app.addHook('preValidation', async (request) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    const origin = request.headers.origin;
    if (!origin) return; // ブラウザ以外のクライアントはOriginを送らない
    if (!isAllowedOrigin(origin)) {
      throw new ApiError(403, 'FORBIDDEN', '許可されていないOriginからの操作です');
    }
  });

  // セキュリティヘッダー（APIレスポンスに最小限を付与）
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('cache-control', 'no-store');
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply.code(error.status).send({
        error: { code: error.code, message: error.message, details: error.details },
      });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: '入力内容を確認してください',
          details: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
        },
      });
    }
    // 不正な形式のID・日付はPostgreSQLが拒否する。内部エラーではなく入力エラーとして返す。
    if (['22P02', '22007', '22008'].includes((error as { code?: string }).code ?? '')) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'IDまたは日付の形式が正しくありません' },
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode === 429) {
      return reply.code(429).send({
        error: { code: 'RATE_LIMITED', message: '試行回数が多すぎます。しばらく待ってから再試行してください' },
      });
    }
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      // Fastify のボディ解析エラー等は 4xx として返す（500 にしない）。
      return reply.code(statusCode).send({
        error: { code: 'BAD_REQUEST', message },
      });
    }
    request.log.error({ message }, 'unhandled error');
    return reply.code(500).send({
      error: { code: 'INTERNAL', message: 'サーバー内部でエラーが発生しました' },
    });
  });

  await registerHealthRoutes(app, deps);
  await registerAuthRoutes(app, deps);
  await registerMasterRoutes(app, deps);
  await registerAgentRoutes(app, deps);
  await registerRequestRoutes(app, deps);
  await registerDashboardRoutes(app, deps);
  await registerAuditRoutes(app, deps);
  await registerSampleRoutes(app, deps);

  return app;
}

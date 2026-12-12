import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config';
import { loginSchema, type SessionUser } from '@agenthub/shared';
import type { AppDeps } from '../app';
import { withTransaction } from '../db';
import { writeAudit } from '../audit';
import { roleAllowed } from '../identity';
import { unauthorized } from '../errors';
import { verifyPin } from '../security';
import { SESSION_COOKIE, clearSessionCookie, createSession, destroySession, requireUser, setSessionCookie } from '../auth';

interface UserRow {
  id: string;
  login: string;
  name: string;
  role: SessionUser['role'];
  department: string;
  password_salt: string;
  password_hash: string;
}

/**
 * ログイン試行を数える単位。X-Forwarded-For は送信者が自由に付けられるため使わない。
 * APIは127.0.0.1で待ち受け、公開経路はCloudflareだけなので、Cloudflareが設定する値を使う。
 */
function loginRateKey(request: FastifyRequest): string {
  const edge = request.headers['cf-connecting-ip'];
  return typeof edge === 'string' && edge ? edge : (request.socket.remoteAddress ?? 'unknown');
}

export async function registerAuthRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  // ログイン候補。PINは含めない。demo は共通のデモPIN、production は管理者が配布したPINを使う。
  app.get('/api/auth/demo-users', async () => {
    const result = await deps.pool.query<UserRow>(
      `select id, login, name, role, department, password_salt, password_hash from app_users order by
         case role when 'admin' then 1 when 'developer' then 2 when 'security' then 3 when 'approver' then 4 when 'user' then 5 else 6 end`,
    );
    const production = config.appMode === 'production';
    return {
      demo: !production,
      hint: production
        ? 'PINは管理者から配布されたものを使用してください'
        : 'デモ用PINはログイン画面の案内を参照してください（架空の利用者・架空のデータ）',
      users: result.rows.filter(u => roleAllowed(u.role)).map((u) => ({ login: u.login, name: u.name, role: u.role, department: u.department })),
    };
  });

  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: {
          max: config.nodeEnv === 'test' ? 1000 : config.loginRateLimitMax,
          timeWindow: '1 minute',
          keyGenerator: loginRateKey,
        },
      },
    },
    async (request, reply) => {
      const body = loginSchema.parse(request.body);
      // 期限切れセッションを掃除してから認証する。
      await deps.pool.query(`delete from sessions where expires_at < now()`);
      const result = await deps.pool.query<UserRow>(`select * from app_users where login = $1`, [body.login]);
      const row = result.rows[0];
      const ok = row ? await verifyPin(body.pin, row.password_salt, row.password_hash) : false;
      if (!row || !ok || !roleAllowed(row.role)) {
        await withTransaction(deps.pool, (client) =>
          writeAudit(client, {
            actorId: null,
            actorName: '未認証',
            actorRole: 'system',
            action: 'auth.login_failed',
            targetType: 'user',
            targetId: row?.id ?? 'unknown',
            detail: { login: body.login, reason: 'invalid_credentials' },
          }),
        );
        throw unauthorized('ログインIDまたはPINが違います');
      }

      const { token, expiresAt } = await createSession(deps.pool, row.id);
      setSessionCookie(reply, token, expiresAt, request.protocol === 'https');
      await withTransaction(deps.pool, (client) =>
        writeAudit(client, {
          actorId: row.id,
          actorName: row.name,
          actorRole: row.role,
          action: 'auth.login',
          targetType: 'user',
          targetId: row.id,
          detail: { login: row.login, demo: config.appMode !== 'production' },
        }),
      );
      const user: SessionUser = {
        id: row.id,
        login: row.login,
        name: row.name,
        role: row.role,
        department: row.department,
      };
      return reply.send({ user });
    },
  );

  app.post('/api/auth/logout', async (request, reply) => {
    const user = requireUser(request);
    const token = request.cookies[SESSION_COOKIE];
    if (token) await destroySession(deps.pool, token);
    clearSessionCookie(reply);
    await withTransaction(deps.pool, (client) =>
      writeAudit(client, {
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role,
        action: 'auth.logout',
        targetType: 'user',
        targetId: user.id,
        detail: {},
      }),
    );
    return reply.send({ ok: true });
  });

  app.get('/api/auth/me', async (request) => ({ user: requireUser(request) }));
}

import type { FastifyRequest } from 'fastify';
import type { FastifyReply } from 'fastify';
import type { Role, SessionUser } from '@agenthub/shared';
import type { DbPool } from './db';
import { sessionHash, roleAllowed } from './identity';
import { newSessionToken } from './security';
import { unauthorized } from './errors';
import { config } from './config';

export const SESSION_COOKIE = 'agenthub_session';

interface SessionRow {
  token_hash: string;
  expires_at: Date;
  user_id: string;
  login: string;
  name: string;
  role: Role;
  department: string;
}

export async function createSession(pool: DbPool, userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = newSessionToken();
  const expiresAt = new Date(Date.now() + config.sessionTtlHours * 60 * 60 * 1000);
  await pool.query(
    `insert into sessions (user_id, token_hash, expires_at) values ($1, $2, $3)`,
    [userId, sessionHash(token), expiresAt.toISOString()],
  );
  return { token, expiresAt };
}

export async function loadSession(pool: DbPool, token: string): Promise<SessionUser | null> {
  const result = await pool.query<SessionRow>(
    `select s.expires_at, u.id as user_id, u.login, u.name, u.role, u.department
       from sessions s join app_users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [sessionHash(token)],
  );
  const row = result.rows[0];
  if (!row || !roleAllowed(row.role)) return null;
  return {
    id: row.user_id,
    login: row.login,
    name: row.name,
    role: row.role,
    department: row.department,
  };
}

export async function destroySession(pool: DbPool, token: string): Promise<void> {
  await pool.query(`delete from sessions where token_hash = $1`, [sessionHash(token)]);
}

export function setSessionCookie(reply: FastifyReply, token: string, expiresAt: Date, httpsRequest = false): void {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure || httpsRequest,
    path: '/',
    expires: expiresAt,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export function requireUser(request: FastifyRequest): SessionUser {
  if (!request.user) throw unauthorized();
  return request.user;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: SessionUser;
  }
}

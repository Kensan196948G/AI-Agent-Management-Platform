import { AsyncLocalStorage } from 'node:async_hooks';
import { createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Role } from '@agenthub/shared';
import { sha256 } from './security';
import { unauthorized } from './errors';

interface Identity { subject: string; roles: Role[] }
export interface AccessConfig { issuer: string; audience: string; grants: Record<string, Role[]> }
const context = new AsyncLocalStorage<Identity>();
export function currentSubject(): string | null { return context.getStore()?.subject ?? null; }
export function roleAllowed(role: Role): boolean {
  const identity = context.getStore();
  return !identity || identity.roles.includes(role);
}
export function sessionHash(token: string): string {
  const subject = currentSubject();
  return sha256(subject ? subject + ':' + token : token);
}

export function accessConfig(): AccessConfig {
  return JSON.parse(readFileSync(join(homedir(), '.config/agenthub/access.json'), 'utf8'));
}

type Key = JsonWebKey & { kid: string };
export function accessVerifier(settings: AccessConfig, getKeys = async (): Promise<Key[]> => {
  const result = await fetch(settings.issuer + '/cdn-cgi/access/certs', {
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!result.ok) throw unauthorized();
  return (await result.json() as { keys: Key[] }).keys;
}) {
  const { issuer, audience, grants } = settings;
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
      !audience || !Object.keys(grants).length) throw new Error('Accessの発行元、対象アプリ、個人別権限が必要です');
  let keys: Key[] = [];
  let expires = 0;
  let nextRefresh = 0;
  return async (token: string): Promise<Identity> => {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every(s => /^[A-Za-z0-9_-]+$/.test(s))) throw unauthorized();
    const [header, body, signature] = parts;
    const meta = JSON.parse(Buffer.from(header, 'base64url').toString());
    if (meta.alg !== 'RS256' || typeof meta.kid !== 'string' || meta.crit) throw unauthorized();
    const now = Date.now();
    if (now >= expires || (!keys.some(k => k.kid === meta.kid) && now >= nextRefresh)) {
      keys = await getKeys();
      expires = now + 300_000;
      nextRefresh = now + 15_000;
    }
    const jwk = keys.find(k => k.kid === meta.kid && k.kty === 'RSA' && (!k.alg || k.alg === 'RS256'));
    if (!jwk || !verify('RSA-SHA256', Buffer.from(header + '.' + body),
        createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'))) throw unauthorized();
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    const time = Math.floor(Date.now() / 1000);
    if (data.iss !== issuer || !Array.isArray(data.aud) || !data.aud.includes(audience) ||
        data.type !== 'app' || typeof data.sub !== 'string' || !data.sub ||
        typeof data.email !== 'string' || !data.email || !Number.isInteger(data.exp) || data.exp <= time ||
        (data.nbf != null && (!Number.isInteger(data.nbf) || data.nbf > time))) throw unauthorized();
    const subject = sha256(issuer + ':' + data.email.trim().toLowerCase());
    const roles = grants[subject];
    if (!Array.isArray(roles) || !roles.length) throw unauthorized();
    return { subject, roles };
  };
}

// 検証済みコンテキストをこの要求だけに伝搬する。Cookie・JWT・メールは履歴に残さない。
export function withIdentity(person: Identity, next: () => void): void {
  context.run(person, next);
}

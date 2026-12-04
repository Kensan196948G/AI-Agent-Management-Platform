import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:19751';
const API = process.env.E2E_API_URL ?? BASE;
const target = new URL(BASE);
const ROLES = ['admin', 'developer', 'security', 'approver', 'user', 'auditor'] as const;

/** ログインはレート制限（10回/分）があるため、6ロール分だけ実行してCookieを保存する。 */
export default async function globalSetup(): Promise<void> {
  const health = await fetch(`${API}/api/health`);
  if (!health.ok) throw new Error(`API is not healthy at ${API}: ${health.status}`);
  const dir = path.resolve(process.cwd(), '.auth');
  fs.mkdirSync(dir, { recursive: true });

  for (const role of ROLES) {
    const response = await fetch(`${API}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: role, pin: '1234' }),
    });
    if (!response.ok) throw new Error(`login failed for ${role}: ${response.status} ${await response.text()}`);
    const setCookie = response.headers.getSetCookie?.()[0];
    if (!setCookie) throw new Error(`no set-cookie for ${role}`);
    const [pair] = setCookie.split(';');
    const separator = pair.indexOf('=');
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    const state = {
      cookies: [
        {
          name,
          value,
          domain: target.hostname,
          path: '/',
          expires: Math.floor(Date.now() / 1000) + 12 * 3600,
          httpOnly: true,
          secure: target.protocol === 'https:',
          sameSite: 'Lax' as const,
        },
      ],
      origins: [],
    };
    fs.writeFileSync(path.join(dir, `${role}.json`), JSON.stringify(state, null, 2));
  }
}

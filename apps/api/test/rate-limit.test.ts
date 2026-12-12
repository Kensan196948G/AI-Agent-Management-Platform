import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { createTestContext, seedTestUsersAndMasters, type TestContext } from './helpers';

let ctx: TestContext;
const original = { nodeEnv: config.nodeEnv, max: config.loginRateLimitMax };

beforeAll(async () => {
  // 上限はルート登録時に決まるため、アプリを作る前に本番相当の設定にする。
  config.nodeEnv = 'development';
  config.loginRateLimitMax = 3;
  ctx = await createTestContext();
  await seedTestUsersAndMasters(ctx.pool);
});
afterAll(async () => {
  Object.assign(config, { nodeEnv: original.nodeEnv, loginRateLimitMax: original.max });
  await ctx.app.close();
  await ctx.pool.end();
});

async function attempt(headers: Record<string, string>): Promise<number> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers,
    payload: { login: 'admin', pin: '0000' },
  });
  return response.statusCode;
}

describe('ログイン試行の制限', () => {
  it('X-Forwarded-For を変えても上限は回避できない', async () => {
    const codes: number[] = [];
    for (let index = 0; index < 5; index += 1) {
      codes.push(await attempt({ 'x-forwarded-for': `203.0.113.${index}` }));
    }
    expect(codes).toEqual([401, 401, 401, 429, 429]);
  });

  it('Cloudflareが示す送信元ごとに数える', async () => {
    expect(await attempt({ 'cf-connecting-ip': '198.51.100.7' })).toBe(401);
  });
});

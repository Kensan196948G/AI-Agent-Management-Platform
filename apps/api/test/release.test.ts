import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import * as identity from '../src/identity';
import { config } from '../src/config';
import { verifyAuditChain, writeAudit } from '../src/audit';
import { sha256 } from '../src/security';
import { withTransaction } from '../src/db';
import { authHeaders, createPublishedAgent, createTestContext, login, seedTestUsersAndMasters, type TestContext } from './helpers';

let ctx: TestContext;
const mode = config.appMode;
beforeEach(async () => {
  ctx = await createTestContext();
  await seedTestUsersAndMasters(ctx.pool);
});
afterEach(async () => {
  config.appMode = mode;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await ctx.app.close();
  await ctx.pool.end();
});

it('Accessの署名、対象、期限、個人別権限とセッションの紐付け、監査記録を確認する', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const issuer = 'https://test-team.cloudflareaccess.com';
  const email = 'operator@example.invalid';
  const other = 'second@example.invalid';
  const sub = sha256(issuer + ':' + email);
  const audience = 'unit-test';
  vi.spyOn(identity, 'accessConfig').mockReturnValue({
    issuer, audience, grants: { [sub]: ['user'], [sha256(issuer + ':' + other)]: ['user'] },
  });
  const certs = vi.fn(async () => Response.json({ keys: [
    { ...publicKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'key1' },
  ] }));
  vi.stubGlobal('fetch', certs);
  const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const jwt = (claims = {}) => {
    const text = encode({ alg: 'RS256', kid: 'key1' }) + '.' +
      encode({ type: 'app', iss: issuer, aud: [audience], email, sub: 'unit', exp: Math.floor(Date.now()/1000)+120, ...claims });
    return text + '.' + sign('RSA-SHA256', Buffer.from(text), privateKey).toString('base64url');
  };
  config.appMode = 'production';
  const app = await buildApp({ pool: ctx.pool, logger: false });
  try {
    const path = '/api/auth/demo-users';
    const headers = (token: string) => ({ 'cf-access-jwt-assertion': token });
    for (const token of ['', jwt({ exp: 1 }), jwt({ aud: ['other'] }), jwt({ iss: 'other' }), jwt({ type: 'org' }),
      jwt({ email: 'unknown@example.invalid' }), jwt({ nbf: 4102444800 }), jwt() + 'x']) {
      const response = await app.inject({ method: 'GET', url: path, headers: headers(token) });
      expect(response.statusCode).toBe(401);
    }
    const valid = headers(jwt());
    const menu = await app.inject({ method:'GET', url:path, headers:valid });
    expect(menu.json().users.map((u: { role:string }) => u.role)).toEqual(['user']);
    const auth = (loginId: string) => app.inject({ method:'POST', url:'/api/auth/login',
      payload:{ login:loginId, pin:'1234' }, headers:valid });
    expect((await auth('admin')).statusCode).toBe(401);
    const start = await auth('user');
    expect(start.statusCode).toBe(200);
    const cookie = start.cookies[0].name + '=' + start.cookies[0].value;
    const me = (token: string) => app.inject({method:'GET', url:'/api/auth/me', headers:{...headers(token), cookie}});
    expect((await me(jwt())).statusCode).toBe(200);
    expect((await me(jwt({ email:other }))).statusCode).toBe(401);
    const rows = await ctx.pool.query("select detail from audit_logs where action='auth.login'");
    expect(rows.rows[0].detail.accessSubject).toBe(sub);
    expect(JSON.stringify(rows.rows)).not.toContain(email);
    expect((await verifyAuditChain(ctx.pool)).valid).toBe(true);
    expect(certs).toHaveBeenCalledTimes(1);
  } finally { await app.close(); }
});

it('L4の再開申請を永続化し、競合・権限・二段階と最終判断を検証する', async () => {
  const { app, pool } = ctx;
  const {id} = await createPublishedAgent(app);
  await pool.query('update agents set risk_level=4 where id=$1', [id]);
  const admin = await login(app, 'admin'), sec = await login(app,'security'), approver = await login(app,'approver');
  const send = (cookie:string, url:string, payload: Record<string, unknown>) =>
    app.inject({method:'POST', url, payload, headers:authHeaders(cookie)});
  const reason = '試験での対策実施確認';
  expect((await send(admin,'/api/agents/'+id+'/suspend',{scope:'agent',reason})).statusCode).toBe(200);
  const url = '/api/agents/'+id+'/resume-requests';
  expect((await send(approver,url,{reason})).statusCode).toBe(403);
  const attempts = await Promise.all([send(sec,url,{reason}), send(admin,url,{reason})]);
  expect(attempts.map(x=>x.statusCode).sort()).toEqual([200,409]);
  const requestId = attempts.find(x=>x.statusCode===200)!.json().id;
  const decide = (cookie:string) => send(cookie,'/api/resume-requests/'+requestId+'/decision',{decision:'approved'});
  expect((await decide(admin)).statusCode).toBe(403);
  expect((await decide(approver)).json().status).toBe('reviewed');
  expect((await decide(approver)).statusCode).toBe(403);
  const list = await app.inject({method:'GET',url:'/api/resume-requests',headers:authHeaders(admin)});
  expect(list.json().requests[0]).toMatchObject({id:requestId,needsReview:false,canDecide:true});
  expect((await decide(admin)).json().status).toBe('approved');
  expect((await decide(admin)).statusCode).toBe(409);
  expect((await verifyAuditChain(pool)).valid).toBe(true);
});

it('監査出力は100件を超える場合にも全件を返し、権限外は拒否する', async () => {
  const auditor = await login(ctx.app,'auditor'), user = await login(ctx.app,'user');
  await withTransaction(ctx.pool, async client => {
    for (let i=0;i<105;i++) await writeAudit(client, {actorName:'=1+1',actorRole:'system',
      action:'test',targetType:'unit',targetId:String(i)});
  });
  const download = (cookie:string, format:string) => ctx.app.inject({
    method:'GET', url:'/api/audit-logs/export?format='+format, headers:authHeaders(cookie),
  });
  const csv = await download(auditor,'csv'), json = await download(auditor,'json');
  expect(json.json()).toHaveLength(107);
  expect(csv.body.split('\r\n')).toHaveLength(108);
  expect(csv.body).toContain("'=1+1");
  expect(json.json()[106].actor_name).toBe('=1+1');
  for (const format of ['csv','json']) expect((await download(user,format)).statusCode).toBe(403);
});

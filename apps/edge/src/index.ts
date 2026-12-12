/**
 * Agent Hub 本番の入口（Cloudflare Worker）。
 *
 * - `/api/*`   : PC上の本番API（Fastify）へ中継する。経路は Workers VPC（Tunnel）。ローカル確認では API_ORIGIN。
 * - `/console/*`: 管理コンソール（Vite の SPA）。ファイルが無いパスは `/console/index.html` を返す。
 * - それ以外   : 主WebUI（サンプル原本 + db-bridge.js）と `/raw`（原本）。静的アセットとして配信する。
 *
 * API は Fastify のため Workers 上では動かない（実行時コード生成が禁止されている）。docs/adr/0003 参照。
 */

interface Fetcher {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface Env {
  ASSETS: Fetcher;
  /** Workers VPC サービス（本番Tunnel経由でPC上のAPIへ）。 */
  API?: Fetcher;
  /** API の宛先。VPC 経由のときは Tunnel 側のホスト名、ローカル確認では http://127.0.0.1:<port>。 */
  API_ORIGIN: string;
}

const HTML_HEADERS: Record<string, string> = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

/** ブラウザ由来のヘッダーのうち、APIへ渡さないもの。 */
const DROP_REQUEST_HEADERS = ['host', 'cf-ray', 'cf-visitor', 'cf-ipcountry', 'x-real-ip', 'x-forwarded-for', 'x-forwarded-proto'];

export async function proxyApi(request: Request, env: Env): Promise<Response> {
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, env.API_ORIGIN);
  const headers = new Headers(request.headers);
  for (const name of DROP_REQUEST_HEADERS) headers.delete(name);
  // ログイン回数制限は送信元ごとに数える（apps/api/src/routes/auth.ts）。Cloudflare が設定した値だけを渡す。
  const clientIp = request.headers.get('cf-connecting-ip');
  if (clientIp) headers.set('cf-connecting-ip', clientIp);
  // Cookie の Secure 判定のため、利用者との通信が HTTPS であることを伝える。
  headers.set('x-forwarded-proto', incoming.protocol === 'https:' ? 'https' : 'http');

  const init: RequestInit = { method: request.method, headers, redirect: 'manual' };
  if (request.method !== 'GET' && request.method !== 'HEAD') init.body = await request.arrayBuffer();

  const upstream = env.API ?? { fetch: (input: Request | string, opts?: RequestInit) => fetch(input, opts) };
  let response: Response;
  try {
    response = await upstream.fetch(target.toString(), init);
  } catch {
    return upstreamUnavailable();
  }
  if (!isUpstreamFailure(response)) return response;
  // 中継の失敗（Tunnel・VPC が返したエラーページ）は捨てて、APIの停止として揃える。
  await response.body?.cancel().catch(() => undefined);
  return upstreamUnavailable();
}

/**
 * APIに届かなかったことを示す応答。画面（db-bridge.js / コンソール）は code: 'UPSTREAM' で
 * 「サーバー停止中」の案内を出し、復旧を待って自動で再開する。
 */
function upstreamUnavailable(): Response {
  return Response.json(
    { error: { code: 'UPSTREAM', message: 'APIに接続できません。しばらくしてから再試行してください' } },
    { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '60' } },
  );
}

/**
 * 上流の応答が「APIに届かなかった」ことを示すか。
 * API（Fastify）自身の応答は常に JSON のため、JSON でない 5xx（Tunnel・VPC・Cloudflare のエラーページ、
 * 502/503/504/530 など）だけを中継の失敗とみなす。API が返す JSON の 4xx/5xx（DB停止時の /api/health の 503 を含む）はそのまま返す。
 */
export function isUpstreamFailure(response: Response): boolean {
  if (response.status < 500) return false;
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  return !contentType.includes('application/json');
}

function withHeaders(response: Response, extra: Record<string, string>): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function assetRequest(request: Request, pathname: string): Request {
  const url = new URL(request.url);
  url.pathname = pathname;
  url.search = '';
  return new Request(url.toString(), { method: 'GET', headers: request.headers });
}

export async function serveStatic(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  // 主WebUI（db-bridge.js を注入したもの）と原本
  if (url.pathname === '/' || url.pathname === '/index.html') {
    return withHeaders(await env.ASSETS.fetch(assetRequest(request, '/index.html')), HTML_HEADERS);
  }
  if (url.pathname === '/raw' || url.pathname === '/raw.html') {
    // 原本のスクリプトが同じホストに残る旧DB画面の保存状態を読まないようにする。
    return withHeaders(await env.ASSETS.fetch(assetRequest(request, '/raw.html')), {
      ...HTML_HEADERS,
      'content-security-policy': 'sandbox allow-scripts allow-downloads allow-modals',
    });
  }
  if (url.pathname === '/console') {
    return Response.redirect(new URL('/console/', url).toString(), 302);
  }
  const response = await env.ASSETS.fetch(request);
  if (response.status === 404 && url.pathname.startsWith('/console/')) {
    // コンソールの画面遷移（/console/catalog など）は SPA の index.html で処理する。
    return withHeaders(await env.ASSETS.fetch(assetRequest(request, '/console/index.html')), HTML_HEADERS);
  }
  if ((response.headers.get('content-type') ?? '').includes('text/html')) return withHeaders(response, HTML_HEADERS);
  return response;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return proxyApi(request, env);
    return serveStatic(request, env);
  },
};

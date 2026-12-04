// Cloudflare Pages Function: /api/* を Tunnel 先の Fastify API へ同一オリジンで転送する。
// ブラウザから見ると同一オリジンになるため、HttpOnly / SameSite=Lax のセッションCookieをそのまま使える。
const DEFAULT_ORIGIN = 'https://agenthub-api-mvp.mirai-dx-platform.com';

export async function onRequest(context) {
  const { request, env } = context;
  const incoming = new URL(request.url);
  const origin = env.API_ORIGIN || DEFAULT_ORIGIN;
  const target = new URL(incoming.pathname + incoming.search, origin);

  const headers = new Headers(request.headers);
  headers.delete('host');
  // Cloudflare 内部ヘッダーは転送しない
  headers.delete('cf-connecting-ip');
  headers.delete('cf-ipcountry');
  headers.delete('cf-ray');
  headers.delete('cf-visitor');
  headers.delete('x-forwarded-proto');
  headers.delete('x-real-ip');

  const init = {
    method: request.method,
    headers,
    redirect: 'manual',
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = await request.arrayBuffer();
  }

  const upstream = await fetch(target.toString(), init);
  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.delete('content-encoding');
  responseHeaders.delete('content-length');
  responseHeaders.delete('transfer-encoding');

  // Set-Cookie は複数あり得るため個別に引き継ぐ。
  const cookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
  if (cookies.length > 0) {
    responseHeaders.delete('set-cookie');
    for (const cookie of cookies) responseHeaders.append('set-cookie', cookie);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

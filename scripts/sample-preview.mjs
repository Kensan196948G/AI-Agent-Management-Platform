#!/usr/bin/env node
/**
 * 添付のオフラインサンプル（V1.2）を100%そのまま配信しつつ、
 * DBブリッジ用のスクリプトを配信時に注入する静的サーバ。
 *
 * - `/`            : サンプルHTML + <script src="/db-bridge.js" defer></script>
 * - `/raw`         : 改変前のサンプルHTML（同一性確認用）
 * - `/db-bridge.js`: DBブリッジ
 * - `/api/*`       : Fastify API（127.0.0.1:19750）へプロキシ
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SAMPLE_DIR = path.join(ROOT, 'apps/web/sample');
const SAMPLE_FILE = path.join(SAMPLE_DIR, 'index.html');
const BRIDGE_FILE = path.join(SAMPLE_DIR, 'db-bridge.js');
const API_HOST = process.env.API_HOST ?? '127.0.0.1';
const API_PORT = Number(process.env.API_PORT ?? 19750);
const PORT = Number(process.env.SAMPLE_PORT ?? 19752);
const HOST = process.env.SAMPLE_HOST ?? '127.0.0.1';

if (!fs.existsSync(SAMPLE_FILE)) {
  console.error(`sample not found: ${SAMPLE_FILE}`);
  process.exit(1);
}

const rawHtml = fs.readFileSync(SAMPLE_FILE, 'utf8');
const injectedHtml = rawHtml.replace('</body>', '  <script src="/db-bridge.js" defer></script>\n</body>');
if (injectedHtml === rawHtml) {
  console.error('could not inject db-bridge.js (no </body>)');
  process.exit(1);
}

function proxyApi(request, response) {
  const target = http.request(
    {
      host: API_HOST,
      port: API_PORT,
      method: request.method,
      path: request.url,
      headers: { ...request.headers, host: `${API_HOST}:${API_PORT}` },
    },
    (upstream) => {
      response.writeHead(upstream.statusCode ?? 502, upstream.headers);
      upstream.pipe(response);
    },
  );
  target.on('error', (error) => {
    response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: { code: 'UPSTREAM', message: String(error.message) } }));
  });
  request.pipe(target);
}

const server = http.createServer((request, response) => {
  const url = request.url ?? '/';

  if (url.startsWith('/api/')) {
    proxyApi(request, response);
    return;
  }

  if (url === '/' || url.startsWith('/index.html')) {
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    response.end(injectedHtml);
    return;
  }

  if (url === '/raw' || url === '/raw.html') {
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(rawHtml);
    return;
  }

  if (url === '/db-bridge.js') {
    if (!fs.existsSync(BRIDGE_FILE)) {
      response.writeHead(404);
      response.end('bridge not found');
      return;
    }
    response.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-store',
    });
    fs.createReadStream(BRIDGE_FILE).pipe(response);
    return;
  }

  if (url === '/favicon.ico') {
    response.writeHead(204);
    response.end();
    return;
  }

  response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  response.end('not found');
});

server.listen(PORT, HOST, () => {
  console.log(
    `sample preview: http://${HOST}:${PORT}/ (raw ${Buffer.byteLength(rawHtml)} bytes, bridge injected, /api -> ${API_HOST}:${API_PORT})`,
  );
});

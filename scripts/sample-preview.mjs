#!/usr/bin/env node
/**
 * 添付のオフラインサンプル（V1.2）を100%そのまま配信する静的サーバ。
 * サンプルは単一HTMLで完結し、外部アセット・APIを必要としない。
 * 実DB版のWebUIは別ホスト（agenthub-console）で配信する。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const FILE = path.resolve(process.cwd(), 'apps/web/sample/index.html');
const PORT = Number(process.env.SAMPLE_PORT ?? 19752);
const HOST = process.env.SAMPLE_HOST ?? '127.0.0.1';

if (!fs.existsSync(FILE)) {
  console.error(`sample not found: ${FILE}`);
  process.exit(1);
}
const body = fs.readFileSync(FILE);
const etag = `"${body.length.toString(16)}"`;

const server = http.createServer((request, response) => {
  const url = request.url ?? '/';
  if (url === '/' || url === '/index.html') {
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      etag,
    });
    response.end(body);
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
  console.log(`sample preview: http://${HOST}:${PORT}/ (${body.length} bytes, sha256=54ebf753...)`);
});

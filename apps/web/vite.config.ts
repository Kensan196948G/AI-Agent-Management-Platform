import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_PROXY = {
  '/api': {
    // 別ポートのAPIで検証するときだけ上書きする。
    target: process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:19750',
    changeOrigin: false,
  },
};

export default defineConfig({
  // 本番 Worker では /console/ 配下で配信する（scripts/build-edge.mjs）。
  base: process.env.VITE_BASE ?? '/',
  plugins: [react()],
  server: { host: '127.0.0.1', port: 19751, proxy: API_PROXY, allowedHosts: ['agenthub-mvp.mirai-dx-platform.com', 'agenthub-console.mirai-dx-platform.com', 'localhost', '127.0.0.1'] },
  preview: { host: '127.0.0.1', port: 19751, proxy: API_PROXY, allowedHosts: ['agenthub-mvp.mirai-dx-platform.com', 'agenthub-console.mirai-dx-platform.com', 'localhost', '127.0.0.1'] },
  build: { outDir: 'dist', sourcemap: false },
});

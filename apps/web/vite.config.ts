import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_PROXY = {
  '/api': {
    target: 'http://127.0.0.1:19750',
    changeOrigin: false,
  },
};

export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1', port: 19751, proxy: API_PROXY, allowedHosts: ['agenthub-mvp.mirai-dx-platform.com', 'agenthub-console.mirai-dx-platform.com', 'localhost', '127.0.0.1'] },
  preview: { host: '127.0.0.1', port: 19751, proxy: API_PROXY, allowedHosts: ['agenthub-mvp.mirai-dx-platform.com', 'agenthub-console.mirai-dx-platform.com', 'localhost', '127.0.0.1'] },
  build: { outDir: 'dist', sourcemap: false },
});

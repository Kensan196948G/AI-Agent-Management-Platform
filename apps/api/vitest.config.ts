import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // 日付のずれはUTCより進んだ環境でだけ起きるため、CIでもJSTで実行する。
    env: { TZ: 'Asia/Tokyo' },
    include: ['test/**/*.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 30000,
  },
});

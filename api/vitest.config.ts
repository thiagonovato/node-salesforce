import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // tests share one Postgres database, so files run one at a time
    fileParallelism: false,
    testTimeout: 15000,
  },
});

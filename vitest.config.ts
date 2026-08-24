import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup-env.ts'],
    hookTimeout: 60_000,
    testTimeout: 120_000,
    fileParallelism: false,
  },
});

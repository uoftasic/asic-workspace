import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/e2e/**/*.test.ts'],
    environment: 'node',
    globals: false,
    testTimeout: 180000,
    hookTimeout: 180000,
    sequence: {
      concurrent: false,
    },
  },
});

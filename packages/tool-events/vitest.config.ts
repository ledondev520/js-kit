import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Some tests start three programs in a row and let one run into its time limit.
    testTimeout: 30_000,
    include: ['test/**/*.test.ts'],
  },
});

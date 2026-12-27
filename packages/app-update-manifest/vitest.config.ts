import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // apksigner starts Java, which takes seconds on a busy machine.
    testTimeout: 60_000,
  },
});

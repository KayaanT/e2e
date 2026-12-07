import { defineConfig } from 'vitest/config';

/** One file, in order: each intake owns a real browser, and the comparison needs all of them. */
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    pool: 'forks',
    fileParallelism: false,
  },
});

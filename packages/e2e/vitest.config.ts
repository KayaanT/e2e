import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

const env = { E2E_TELEMETRY_DISABLED: '1', E2E_UPDATE_CHECK_DISABLED: '1', E2E_CACHE_DIR: '' };

export default defineConfig({
  test: {
    server: { deps: { external: [/[\\/]packages[\\/](?:e2e|web|mobile|github|kernel|eas)[\\/]dist[\\/]/] } },
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
    env,
    projects: [
      {
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          testTimeout: 30_000,
          hookTimeout: 30_000,
          pool: 'forks',
          env,
        },
      },
      {
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          server: { deps: { external: [/[\\/]packages[\\/](?:core|e2e|web|mobile|github|kernel|eas)[\\/]dist[\\/]/] } },
          testTimeout: 30_000,
          hookTimeout: 30_000,
          pool: 'forks',
          env,
          maxWorkers: process.env['CI'] ? 3 : Math.max(1, Math.min(9, Math.floor(availableParallelism() / 2))),
          minWorkers: 1,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});

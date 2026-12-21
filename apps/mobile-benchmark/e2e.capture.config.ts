import type { E2EConfig } from 'e2e';
import base from './e2e.config.ts';

export default {
  ...base,
  projectId: 'dev.e2e.mobile-benchmark-capture',
  tests: 'tests-capture/**/*.e2e.ts',
  workers: 1,
  retries: 0,
  reporters: ['list'],
} satisfies E2EConfig;

import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';

export default {
  projectId: 'dev.e2e.testbed-touch',
  tests: 'tests-touch/**/*.e2e.ts',
  targets: [
    {
      name: 'touch',
      engine: web({ touchscreen: true }),
      app: {
        url: 'http://127.0.0.1:4276',
        command: { executable: 'node', args: ['app/server.mjs'], env: { PORT: '4276' } },
      },
    },
  ],
} satisfies E2EConfig;

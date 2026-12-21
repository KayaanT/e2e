import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';
import { github } from '@e2e-dev/github';
import { htmlReport } from '@e2e-dev/html-reporter';

export default {
  projectId: 'dev.e2e.web-benchmark',
  tests: 'tests/**/*.e2e.ts',
  targets: [
    {
      name: 'web',
      engine: web(),
      app: {
        url: 'http://127.0.0.1:4280',
        command: { executable: 'pnpm', args: ['run', 'start'], reuseExisting: true },
      },
    },
  ],
  reporters: ['list', github({ key: 'web', artifact: htmlReport() })],
  credentials: {
    benchmark: {
      username: 'tester@tester.army',
      password: 'benchmark123',
    },
  },
} satisfies E2EConfig;

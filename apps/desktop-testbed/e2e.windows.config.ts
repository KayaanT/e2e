import type { E2EConfig } from 'e2e';
import { desktop } from '@e2e-dev/desktop';
import base from './e2e.config.ts';

export default {
  ...base,
  projectId: 'dev.e2e.desktop-testbed-windows',
  tests: 'tests-windows/**/*.e2e.ts',
  targets: [{ name: 'windows', engine: desktop(), app: { appPath: 'build/SignInForm.exe' } }],
} satisfies E2EConfig;

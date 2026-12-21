import type { E2EConfig } from 'e2e';
import { desktop } from '@e2e-dev/desktop';
import base from './e2e.config.ts';

export default {
  ...base,
  projectId: 'dev.e2e.desktop-testbed-menubar',
  tests: 'tests-menubar/**/*.e2e.ts',
  targets: [{ name: 'macos', engine: desktop(), app: { appPath: 'build/FocusTimer.app' } }],
} satisfies E2EConfig;

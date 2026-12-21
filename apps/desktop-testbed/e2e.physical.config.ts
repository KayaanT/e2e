import type { E2EConfig } from 'e2e';
import { desktop } from '@e2e-dev/desktop';
import base from './e2e.config.ts';

export default {
  ...base,
  projectId: 'dev.e2e.desktop-testbed-physical',
  tests: 'tests-physical/**/*.e2e.ts',
  workers: 1,
  targets: [{ ...base.targets[0], engine: desktop({ physicalInput: true }) }],
} satisfies E2EConfig;

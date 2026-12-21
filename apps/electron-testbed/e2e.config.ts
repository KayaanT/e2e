import type { E2EConfig } from 'e2e';
import { electron } from '@e2e-dev/electron';

export const target = {
  name: 'electron',
  engine: electron({ env: { E2E_ELECTRON_HIDDEN: process.env.E2E_ELECTRON_HEADED === '1' ? '0' : '1' } }),
  app: { appPath: '.', launchArguments: ['--greeting=Hello from e2e'] },
};

export default {
  projectId: 'dev.e2e.electron-testbed',
  targets: [target],
  credentials: {
    ada: {
      username: 'ada',
      password: 'hunter2',
    },
  },
} satisfies E2EConfig;

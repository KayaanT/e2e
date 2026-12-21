import type { E2EConfig } from 'e2e';
import { desktop } from '@e2e-dev/desktop';

export const target = {
  name: 'macos',
  engine: desktop(),
  app: { appPath: 'build/SignInForm.app' },
};

export default {
  projectId: 'dev.e2e.desktop-testbed',
  targets: [target],
  credentials: {
    ada: {
      username: 'ada',
      password: 'hunter2',
    },
  },
} satisfies E2EConfig;

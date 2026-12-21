import type { E2EConfig } from 'e2e';
import agentConfig from './e2e.agent.config.ts';

export default {
  ...agentConfig,
  projectId: 'dev.e2e.testbed-mixed',
  tests: ['tests/**/*.e2e.ts', 'tests-agent/**/*.e2e.ts'],
} satisfies E2EConfig;

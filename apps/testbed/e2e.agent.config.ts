import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';
import { gateway } from 'ai';

if (process.env.E2E_DEVTOOLS !== undefined && process.env.E2E_DEVTOOLS !== '') {
  const { registerTelemetry } = await import('ai');
  const { DevToolsTelemetry } = await import('@ai-sdk/devtools');
  registerTelemetry(DevToolsTelemetry());
}

export default {
  projectId: 'dev.e2e.testbed-agent',
  tests: 'tests-agent/**/*.e2e.ts',
  targets: [
    {
      name: 'web',
      engine: web(),
      app: {
        url: 'http://127.0.0.1:4272',
        command: { executable: 'node', args: ['app/server.mjs'], env: { PORT: '4272' } },
      },
    },
  ],
  timeout: 300_000,
  agents: {
    default: {
      model: gateway(process.env.E2E_MODEL ?? 'openai/gpt-6-luna-fast'),
      judgmentTimeout: 90_000,
      maxSteps: 40,
      maxModelCalls: 60,
      context: [
        'This is the e2e playground app: a small multi-page site with todos,',
        'forms, a sign-in flow, a workspace wizard, and release notes.',
        'Prefer the control whose accessible name matches the request exactly.',
      ].join(' '),
    },
  },
  credentials: {
    admin: {
      username: 'admin',
      password: 'admin-pass',
    },
  },
} satisfies E2EConfig;

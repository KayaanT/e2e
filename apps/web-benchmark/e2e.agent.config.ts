import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { E2EConfig } from 'e2e';
import { registerProviderKey } from 'e2e/agent';
import { github } from '@e2e-dev/github';
import { htmlReport } from '@e2e-dev/html-reporter';
import { gateway } from 'ai';
import base from './e2e.config.ts';

const apiKey = process.env.E2E_API_KEY;

const provider =
  apiKey === undefined || apiKey === ''
    ? gateway
    : createOpenAICompatible({
        name: 'e2e',
        baseURL: 'https://gateway.e2e.com/v1',
        apiKey,
        supportsStructuredOutputs: true,
        supportsMultiPartToolContent: true,
      });
registerProviderKey('E2E_API_KEY', apiKey);

export default {
  ...base,
  projectId: 'dev.e2e.web-benchmark-agent',
  tests: 'tests-agent/**/*.e2e.ts',
  timeout: 300_000,
  actionTimeout: 90_000,
  reporters: ['list', github({ key: process.env.E2E_WEB_BENCHMARK_COMMENT ?? 'web agent', artifact: htmlReport() })],
  agents: {
    default: {
      model: provider(process.env.E2E_MODEL ?? 'openai/gpt-6-luna-fast'),
      maxSteps: 60,
      context: [
        'This is the e2e web benchmark: a list of self-contained scenarios, each',
        'served at /e/<slug>. A step plays out inside the scenario page it starts',
        'on; the "Benchmark Examples" link in the header leaves it, so never',
        'follow it unless the step says so.',
      ].join(' '),
    },
  },
} satisfies E2EConfig;

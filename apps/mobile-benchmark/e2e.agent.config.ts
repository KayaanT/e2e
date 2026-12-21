import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { E2EConfig } from 'e2e';
import { registerProviderKey } from 'e2e/agent';
import { mobileTools } from '@e2e-dev/mobile/tools';
import { gateway } from 'ai';
import base, { android, ios } from './e2e.config.ts';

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
  projectId: 'dev.e2e.mobile-benchmark-agent',
  tests: 'tests-agent/**/*.e2e.ts',
  timeout: 300_000,
  agents: {
    default: {
      model: provider(process.env.E2E_MODEL ?? 'openai/gpt-6-luna-fast'),
      maxSteps: 80,
      judgmentTimeout: 90_000,
      tools: mobileTools(ios, android),
      context: [
        'This is the e2e mobile benchmark: a list of self-contained scenarios',
        'observed through the accessibility tree of an iOS simulator or an',
        'Android emulator. A step plays out inside the scenario screen it',
        'starts on; the back button in the top bar leaves it, so never press',
        'it unless the step says so. The system may interrupt with sheets or',
        'permission dialogs: handle them as the step demands and resume.',
      ].join(' '),
    },
  },
} satisfies E2EConfig;

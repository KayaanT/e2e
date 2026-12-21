import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import { createOAuthFetch } from './fetch.ts';
import { withLogin } from './login-model.ts';
import { USER_AGENT } from '@e2e-dev/core/lib/internal/client-identity';
import { loginHint } from './providers.ts';
import { createCodexProvider } from './providers/openai.ts';
import { withoutServerStorage } from './responses.ts';
import { defaultCredentialStore } from './store.ts';

export function chatgpt(modelId: string): LanguageModelV4 {
  const fetch = createOAuthFetch(createCodexProvider(), {
    store: defaultCredentialStore(),
    userAgent: USER_AGENT,
    loginHint: loginHint('openai'),
  });
  return withLogin(withoutServerStorage(createOpenAI({ apiKey: 'oauth', fetch, name: 'chatgpt' }).responses(modelId)), 'openai');
}

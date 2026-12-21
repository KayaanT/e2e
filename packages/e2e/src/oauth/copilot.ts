import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import { OAuthError } from './errors.ts';
import { createOAuthFetch } from './fetch.ts';
import { withLogin } from './login-model.ts';
import { USER_AGENT } from '@e2e-dev/core/lib/internal/client-identity';
import { markUnservedModel } from '@e2e-dev/core/lib/internal/unserved-model';
import { loginHint } from './providers.ts';
import { COPILOT_API_URL, copilotProtocolFor, copilotRefusal, createCopilotProvider, isCopilotRefusal, type CopilotProtocol } from './providers/github-copilot.ts';
import { withoutServerStorage } from './responses.ts';
import { defaultCredentialStore } from './store.ts';
import type { FetchFunction } from './types.ts';

const LISTING_TIMEOUT_MS = 10_000;

export function copilot(modelId: string): LanguageModelV4 {
  const fetch = createOAuthFetch(createCopilotProvider(), {
    store: defaultCredentialStore(),
    userAgent: USER_AGENT,
    loginHint: loginHint('github-copilot'),
  });
  const chat = createOpenAICompatible({
    name: 'github-copilot',
    baseURL: COPILOT_API_URL,
    apiKey: 'oauth',
    fetch,
    includeUsage: true,
  }).chatModel(modelId);
  return withLogin(
    protocolDelegate(
      chat,
      () => responsesModel(modelId, fetch),
      () => copilotProtocolFor(modelId, fetch, AbortSignal.timeout(LISTING_TIMEOUT_MS)),
      modelId,
    ),
    'github-copilot',
  );
}

async function responsesModel(modelId: string, fetch: FetchFunction): Promise<LanguageModelV4> {
  let createOpenAI: typeof import('@ai-sdk/openai').createOpenAI;
  try {
    ({ createOpenAI } = await import('@ai-sdk/openai'));
  } catch (cause) {
    throw new OAuthError(
      'MISCONFIGURED',
      `GitHub Copilot serves ${modelId} only over its Responses API, which copilot() calls through @ai-sdk/openai; install it beside @ai-sdk/openai-compatible`,
      { cause },
    );
  }
  return withoutServerStorage(createOpenAI({ apiKey: 'oauth', baseURL: COPILOT_API_URL, fetch, name: 'github-copilot' }).responses(modelId));
}

function protocolDelegate(
  chat: LanguageModelV4,
  responses: () => Promise<LanguageModelV4>,
  lookup: () => Promise<CopilotProtocol | undefined>,
  modelId: string,
): LanguageModelV4 {
  let resolved: LanguageModelV4 | undefined;
  let pending: Promise<LanguageModelV4> | undefined;
  const settle = (): Promise<LanguageModelV4> => {
    if (resolved !== undefined) return Promise.resolve(resolved);
    pending ??= (async () => {
      const protocol = await lookup();
      if (protocol === undefined) return chat;
      resolved = protocol === 'responses' ? await responses() : chat;
      return resolved;
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  };
  const refused = (cause: unknown): unknown => (isCopilotRefusal(cause) ? markUnservedModel(cause, copilotRefusal(modelId)) : cause);
  return {
    specificationVersion: chat.specificationVersion,
    get provider() {
      return resolved?.provider ?? chat.provider;
    },
    get modelId() {
      return resolved?.modelId ?? chat.modelId;
    },
    get supportedUrls() {
      return resolved?.supportedUrls ?? chat.supportedUrls;
    },
    doGenerate: async (options) => {
      try {
        options.abortSignal?.throwIfAborted();
        return await (await untilAborted(settle(), options.abortSignal)).doGenerate(options);
      } catch (cause) {
        throw refused(cause);
      }
    },
    doStream: async (options) => {
      try {
        options.abortSignal?.throwIfAborted();
        return await (await untilAborted(settle(), options.abortSignal)).doStream(options);
      } catch (cause) {
        throw refused(cause);
      }
    },
  };
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}


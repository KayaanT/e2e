import type { LanguageModel } from 'ai';
import { isModelInstance } from '../config/agent.ts';
import { ConfigurationError } from '../internal/errors.ts';
import { realmSlot } from '../internal/realm-slot.ts';
import type { ModelInstance } from '../types.ts';
import { AgentError } from './error.ts';

export type AiSdk = Omit<typeof import('ai'), 'ToolChoiceViolationError'>;

/** A live AI SDK language model, as accepted by `generateText`. */
export type SdkLanguageModel = Exclude<LanguageModel, string>;

export function asSdkLanguageModel(instance: ModelInstance): SdkLanguageModel {
  if (!isModelInstance(instance)) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      'value is not an AI SDK language model instance',
    );
  }
  return instance as SdkLanguageModel;
}

const cacheSlot = realmSlot<{ loaded?: AiSdk; failure?: Error }>('e2e.ai-sdk.v1');

function cache(): { loaded?: AiSdk; failure?: Error } {
  let state = cacheSlot.get(globalThis);
  if (state === undefined) {
    state = {};
    cacheSlot.set(globalThis, state);
  }
  return state;
}

export async function loadAiSdk(): Promise<AiSdk> {
  const state = cache();
  if (state.loaded !== undefined) return state.loaded;
  if (state.failure !== undefined) throw missing(state.failure);
  try {
    state.loaded = await import('ai');
    return state.loaded;
  } catch (cause) {
    state.failure = cause instanceof Error ? cause : new Error(String(cause));
    throw missing(state.failure);
  }
}

export async function loadAiSdkIfInstalled(): Promise<AiSdk | undefined> {
  return loadAiSdk().catch(() => undefined);
}

export function loadedAiSdk(): AiSdk | undefined {
  return cache().loaded;
}

export function aiSdk(): AiSdk {
  const state = cache();
  if (state.loaded === undefined) {
    throw new AgentError(
      'MODEL_UNAVAILABLE',
      'the AI SDK has not been loaded; load the ai package before reading the model',
    );
  }
  return state.loaded;
}

function missing(cause: Error): AgentError {
  return new AgentError(
    'MODEL_UNAVAILABLE',
    'the "ai" package is not installed; model-backed agent calls require the optional ' +
      'peer dependency ai@^7 — install it, or configure an agent that brings ' +
      'its own model transport',
    { cause },
  );
}

import type { FinishReason } from 'ai';
import type { ModelInstance } from '@e2e-dev/core/lib/types';

export function createScriptedInstance<Options>(
  provider: string,
  modelId: string,
  doGenerate: (options: Options) => Promise<unknown>,
): ModelInstance {
  return {
    specificationVersion: 'v4',
    provider,
    modelId,
    supportedUrls: {},
    doGenerate,
    async doStream(): Promise<never> {
      throw new Error('scripted models do not stream');
    },
  } as ModelInstance;
}

export function scriptedResult(
  content: readonly unknown[],
  finishReason: FinishReason,
  warnings: readonly ScriptedWarning[] = [],
): object {
  return {
    content,
    finishReason: { unified: finishReason, raw: finishReason === 'length' ? 'max_tokens' : finishReason },
    usage: {
      inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 20, text: 20, reasoning: 0 },
      totalTokens: 120,
    },
    warnings,
  };
}

export interface ScriptedWarning {
  readonly type: 'unsupported' | 'compatibility' | 'other';
  readonly feature?: string;
  readonly details?: string;
}

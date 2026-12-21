import type { AiSdk, SdkLanguageModel } from '../ai-sdk.ts';

const MODEL_CALL_STALL_MS = 120_000;

export function withStallGuard(
  ai: AiSdk,
  model: SdkLanguageModel,
  onStall: (stallMs: number) => void = () => undefined,
  stallMs: number = MODEL_CALL_STALL_MS,
): SdkLanguageModel {
  return ai.wrapLanguageModel({
    model,
    middleware: {
      wrapGenerate: async ({ params, model: inner }) => {
        const stall = new AbortController();
        const timer = setTimeout(() => stall.abort(), stallMs);
        const abortSignal = params.abortSignal === undefined ? stall.signal : AbortSignal.any([params.abortSignal, stall.signal]);
        const stalled = new Promise<never>((_, reject) => {
          stall.signal.addEventListener('abort', () => reject(stall.signal.reason as Error), { once: true });
        });
        try {
          const request = Promise.resolve(inner.doGenerate({ ...params, abortSignal }));
          request.catch(() => undefined);
          return await Promise.race([request, stalled]);
        } catch (cause) {
          if (!stall.signal.aborted || params.abortSignal?.aborted === true) throw cause;
          onStall(stallMs);
          throw new ai.APICallError({
            message: `the model sent no response within ${String(stallMs / 1000)}s`,
            url: 'provider-default',
            requestBodyValues: undefined,
            isRetryable: true,
            cause,
          });
        } finally {
          clearTimeout(timer);
        }
      },
    },
  });
}

import type { StepExecutorContext } from 'e2e';
export interface Recorded<T> {
  readonly value: T;
  readonly usage: { readonly inputTokens?: number | undefined; readonly outputTokens?: number | undefined };
  readonly modelId?: string;
}
export async function recorded<T>(ctx: StepExecutorContext, model: { readonly provider: string; readonly modelId: string }, call: () => Promise<Recorded<T>>): Promise<T> {
  ctx.signal.throwIfAborted();
  const started = performance.now();
  const startedAt = new Date().toISOString();
  let usage: Recorded<T>['usage'] = {};
  let modelId = model.modelId;
  try {
    const result = await call();
    usage = result.usage;
    modelId = result.modelId ?? modelId;
    ctx.signal.throwIfAborted();
    return result.value;
  } finally {
    ctx.budgets.recordModelCall({
      provider: model.provider,
      modelId,
      startedAt,
      durationMs: performance.now() - started,
      ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
      ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
    });
  }
}

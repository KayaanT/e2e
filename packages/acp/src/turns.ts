import type { ExecutorModelCall } from 'e2e';
import type { Usage } from '@agentclientprotocol/sdk/unstable';
import type { AcpSession, PromptImage, TurnReport } from './session.ts';

export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', onAbort!));
}

export function turnUsage(session: AcpSession, report: TurnReport): ExecutorModelCall {
  const usage = report.usage;
  return {
    startedAt: report.startedAt,
    durationMs: report.durationMs,
    ...(session.agentName === undefined ? {} : { provider: session.agentName }),
    ...(session.modelId === undefined ? {} : { modelId: session.modelId }),
    ...(usage === undefined
      ? {}
      : {
          inputTokens: inputTokens(usage),
          outputTokens: usage.outputTokens,
          ...(usage.cachedReadTokens == null ? {} : { cacheReadTokens: usage.cachedReadTokens }),
          ...(usage.cachedWriteTokens == null ? {} : { cacheWriteTokens: usage.cachedWriteTokens }),
        }),
    ...(report.costUsd === undefined ? {} : { estimatedCostUsd: report.costUsd }),
  };
}

function inputTokens(usage: Usage): number {
  const cached = (usage.cachedReadTokens ?? 0) + (usage.cachedWriteTokens ?? 0);
  const cacheApart = cached > 0 && usage.totalTokens >= usage.inputTokens + usage.outputTokens + cached;
  return cacheApart ? usage.inputTokens + cached : usage.inputTokens;
}

export function encodeImage(pixels: { readonly data: Uint8Array; readonly mediaType: string }): PromptImage {
  return { data: Buffer.from(pixels.data).toString('base64'), mimeType: pixels.mediaType };
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

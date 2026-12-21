import { sameRoute } from './route.ts';
import type { ActionTrace, TraceEntry } from './trace.ts';
import type { StepCacheInfo } from '../run/steps.ts';

export function opensWithNavigate(trace: ActionTrace): boolean {
  return trace.actions.find((action) => action.name !== 'tool' && action.name !== 'callTool' && action.name !== 'resize')?.name === 'navigate';
}

/**
 * The full miss vocabulary of the report. `retry` is assigned before any read:
 * outside `cache.strict`, a retry attempt records but never replays (a strict
 * retry replays and records nothing). `no-entry` and `invalid-entry` are
 * assigned by the store-read path; this decision produces the other two.
 */
export type TraceReplayMissReason = 'retry' | 'no-entry' | 'invalid-entry' | 'truncated' | 'wrong-context';

export type TraceReplayDecision =
  | { readonly action: 'replay' }
  | { readonly action: 'miss'; readonly reason: 'truncated' | 'wrong-context' };

export function decideTraceReplay(entry: TraceEntry, currentPath: string | undefined): TraceReplayDecision {
  const trace = entry.payload;
  if (trace.truncated === true) return { action: 'miss', reason: 'truncated' };
  if (opensWithNavigate(trace)) return { action: 'replay' };
  if (trace.startPath === undefined || currentPath === undefined) return { action: 'miss', reason: 'wrong-context' };
  return sameRoute(trace.startPath, currentPath) ? { action: 'replay' } : { action: 'miss', reason: 'wrong-context' };
}

export function missesEveryRun(cache: Pick<StepCacheInfo, 'mode' | 'reason'> | undefined): cache is { readonly mode: 'missed'; readonly reason: 'truncated' } {
  return cache?.mode === 'missed' && cache.reason === 'truncated';
}

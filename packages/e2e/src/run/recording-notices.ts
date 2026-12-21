import { isRetryMode, pairRecording, type RecordingKind } from './recording-modes.ts';
import type { TargetSelection } from '../collect/select.ts';

export function recordingNotices(
  perTarget: readonly TargetSelection[],
  options: { readonly explore?: boolean } = {},
): string[] {
  const trace = retryOnlyNotice('trace', perTarget, options.explore === true);
  const video = retryOnlyNotice('video', perTarget, options.explore === true);
  return [...(trace === undefined ? [] : [trace]), ...(video === undefined ? [] : [video])];
}

function retryOnlyNotice(
  kind: RecordingKind,
  perTarget: readonly TargetSelection[],
  explore: boolean,
): string | undefined {
  const modes = new Set<string>();
  let uncaptured = 0;
  for (const { pairs } of perTarget) {
    for (const pair of pairs) {
      const { mode } = pairRecording(pair, kind);
      if (pair.disposition !== 'run' || !isRetryMode(mode) || pair.options.retries > 0) continue;
      modes.add(`'${mode}'`);
      uncaptured += 1;
    }
  }
  if (uncaptured === 0) return undefined;
  const plural = kind === 'trace' ? 'traces' : 'videos';
  const asked = `${kind}: ${[...modes].join(' and ')} records retries only`;
  if (explore) return `${asked}, and explore runs its goal once, so no ${plural} will be recorded; pass --${kind} on`;
  const tests = uncaptured === 1 ? 'test runs' : 'tests run';
  return `${asked}, and ${uncaptured} ${tests} with retries: 0, so no ${plural} will be recorded for ${uncaptured === 1 ? 'it' : 'them'}; set retries, or ${kind}: 'on'`;
}

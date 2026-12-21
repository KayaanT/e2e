import type { RecordingMode } from '../types/project.ts';

export const RECORDING_MODES: readonly RecordingMode[] = ['off', 'on', 'retain-on-failure', 'on-first-retry', 'on-all-retries'];

export type RecordingKind = 'trace' | 'video';

/**
 * Where an effective mode was set. `default`: nobody set it. `run`: the
 * config root or the CLI flag, which apply to every handle that can record
 * video. `target` and `test`: set for that target or test, so the handle
 * must be able to record the video it asks for.
 */
export type RecordingSource = 'default' | 'run' | 'target' | 'test';

/** One effective mode and where it came from. */
export interface ResolvedRecording {
  readonly mode: RecordingMode;
  readonly source: RecordingSource;
}

export function pairRecording(
  pair: {
    readonly options: { readonly [Kind in RecordingKind]: RecordingMode | undefined };
    readonly target: { readonly [Kind in RecordingKind]: ResolvedRecording };
  },
  kind: RecordingKind,
): ResolvedRecording {
  const own = pair.options[kind];
  return own === undefined ? pair.target[kind] : { mode: own, source: 'test' };
}

/** Which attempts keep what they captured: every one, or only one that ran and did not pass. */
export type Keep = 'always' | 'on-failure';

export interface VideoRecording {
  readonly keep: Keep;
  readonly policy: 'best-effort' | 'required';
  readonly source?: RecordingSource;
}

export interface AttemptRecordings {
  readonly trace: Keep | undefined;
  readonly video: VideoRecording | undefined;
}

export function keeps(keep: Keep, status: 'passed' | 'failed' | 'timed-out' | 'interrupted' | 'skipped'): boolean {
  if (status === 'skipped') return false;
  return keep === 'always' || status !== 'passed';
}

export function isRecordingMode(value: unknown): value is RecordingMode {
  return (RECORDING_MODES as readonly unknown[]).includes(value);
}

export function legacyTraceSpelling(value: unknown): { readonly was: string; readonly mode: RecordingMode } | undefined {
  const block = typeof value === 'object' && value !== null && !Array.isArray(value);
  const record = block ? (value as { record?: unknown }).record : value;
  if (record !== 'retries' && record !== 'all') return undefined;
  const mode = record === 'retries' ? 'on-all-retries' : 'on';
  return { was: block ? `{ record: '${record}' }` : `'${record}'`, mode };
}

export function isRetryMode(mode: RecordingMode): boolean {
  return mode === 'on-first-retry' || mode === 'on-all-retries';
}

export function attemptKeep(mode: RecordingMode, attemptIndex: number): Keep | undefined {
  switch (mode) {
    case 'off':
      return undefined;
    case 'on':
      return 'always';
    case 'retain-on-failure':
      return 'on-failure';
    case 'on-first-retry':
      return attemptIndex === 1 ? 'always' : undefined;
    case 'on-all-retries':
      return attemptIndex >= 1 ? 'always' : undefined;
  }
}

export function attemptVideo(recording: ResolvedRecording, attemptIndex: number): VideoRecording | undefined {
  const keep = attemptKeep(recording.mode, attemptIndex);
  return keep === undefined ? undefined : { keep, policy: recording.source === 'default' ? 'best-effort' : 'required', source: recording.source };
}

export function recordsOnSomeAttempt(mode: RecordingMode, retries: number): boolean {
  return isRetryMode(mode) ? retries >= 1 : mode !== 'off';
}

export function videoDisposition(video: VideoRecording | undefined, status: Parameters<typeof keeps>[1]) {
  return video && { keep: keeps(video.keep, status), policy: video.policy };
}

import { mkdirSync, openAsBlob, statSync } from 'node:fs';
import path from 'node:path';
import { EngineError, type VideoSegment } from '@e2e-dev/core/engine';

/** Handed to a provider's `record`, once per attempt that records video. */
export interface ProviderRecordContext {
  readonly runId: string;
  readonly targetName: string;
  /** The attempt the recording covers. */
  readonly attemptId: string;
  /** The run's environment, the same the provider's `acquire` saw. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Aborts when the attempt is cancelled or its launch budget is spent. */
  readonly signal: AbortSignal;
}

/** Handed to `ProviderRecording.stop`, once per recording. */
export interface ProviderRecordingStopContext {
  /** Absolute directory, already created, a recording written as a file goes into. */
  readonly dir: string;
  /** Aborts when the cleanup budget is spent. */
  readonly signal: AbortSignal;
}

/**
 * What a stopped recording became: a file the provider wrote into the
 * directory it was given, by name, a recording its service keeps, by
 * `http(s)` URL and media type, or none, with the reason, when the service
 * ended the recording without a video, such as one it discarded. A stop
 * that rejects leaves the recording running, so the engine stops it again;
 * `none` ends it.
 */
export type ProviderRecordingResult =
  | { readonly file: string }
  | { readonly url: string; readonly mediaType: string }
  | { readonly none: string };

/** A recording a provider's service makes of the browser it leased, as `record` started it. */
export interface ProviderRecording {
  /** When the recording started, as an ISO timestamp; its first frame is at or just after it. */
  readonly startedAt: string;
  stop(context: ProviderRecordingStopContext): Promise<ProviderRecordingResult>;
}

export interface ProviderRecordingTarget {
  readonly dir: string;
  readonly provider: string;
  readonly leaseId: string;
  readonly signal: AbortSignal;
}

export function isProviderRecording(value: unknown): value is ProviderRecording {
  if (typeof value !== 'object' || value === null) return false;
  const { startedAt, stop } = value as Partial<Record<keyof ProviderRecording, unknown>>;
  return typeof startedAt === 'string' && !Number.isNaN(Date.parse(startedAt)) && typeof stop === 'function';
}

export async function stopProviderRecording(recording: ProviderRecording, target: ProviderRecordingTarget): Promise<VideoSegment> {
  const { dir } = target;
  const what = `${target.provider} recording lease ${target.leaseId}`;
  try {
    mkdirSync(dir, { recursive: true });
  } catch (cause) {
    throw new EngineError('ENGINE_FAILURE', `${what} has no video directory to write into, ${dir}: ${cause instanceof Error ? cause.message : String(cause)}`, { retryable: false, cause });
  }
  let result: unknown;
  try {
    result = await recording.stop({ dir, signal: target.signal });
  } catch (cause) {
    throw new EngineError('ENGINE_FAILURE', `${what} could not finish: ${cause instanceof Error ? cause.message : String(cause)}`, { retryable: false, cause });
  }
  const startedAt = new Date(recording.startedAt).toISOString();
  if (isWrittenFile(result, dir)) {
    const type = path.extname(result.file).toLowerCase() === '.mp4' ? 'video/mp4' : 'video/webm';
    return { data: await openAsBlob(path.join(dir, result.file), { type }), startedAt };
  }
  if (isLink(result)) return { url: hostedVideoUrl(result.url)!, mediaType: result.mediaType.trim(), startedAt };
  const none = typeof result === 'object' && result !== null ? (result as { none?: unknown }).none : undefined;
  if (typeof none === 'string' && none.trim() !== '') throw new EngineError('ENGINE_FAILURE', `${what} ended without a video: ${none.trim()}`, { retryable: false });
  throw new EngineError('ENGINE_FAILURE', `${what} finished without naming a file it wrote into ${dir} or an http(s) URL with a media type`, { retryable: false });
}

function isWrittenFile(result: unknown, dir: string): result is { readonly file: string } {
  if (typeof result !== 'object' || result === null) return false;
  const { file } = result as { file?: unknown };
  if (typeof file !== 'string' || file === '') return false;
  if (file === '.' || file === '..' || file !== path.basename(file)) return false;
  try {
    return statSync(path.join(dir, file), { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

function isLink(result: unknown): result is { readonly url: string; readonly mediaType: string } {
  if (typeof result !== 'object' || result === null) return false;
  const { url, mediaType } = result as { url?: unknown; mediaType?: unknown };
  return hostedVideoUrl(url) !== undefined && typeof mediaType === 'string' && mediaType.trim() !== '';
}

const MAX_VIDEO_URL_CHARS = 2048;

function hostedVideoUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  try {
    const parsed = new URL(url);
    const hosted = (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.host !== '';
    return hosted && parsed.href.length <= MAX_VIDEO_URL_CHARS ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

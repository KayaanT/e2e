import { mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { hostedVideoUrl } from '../internal/urls.ts';
import { diagnosticCall, EngineError, type EngineCall, type SessionVideoSegment, type TargetSession } from '../engine/surface.ts';
import { ConfigurationError, TestError } from '../internal/errors.ts';
import type { RecordedVideo } from '../types.ts';
import { artifactFile } from './artifacts.ts';
import type { ArtifactSink } from './client.ts';

interface Span {
  readonly index: number;
  readonly stem: string;
}

class SessionRecordings {
  private holder: 'attempt' | 'stopping' | Span | undefined;
  private spans = 0;

  constructor(
    private readonly session: TargetSession,
    private readonly targetName: string,
  ) {}

  get spanRunning(): boolean {
    return typeof this.holder === 'object';
  }

  async startAttemptVideo(operation: EngineCall): Promise<void> {
    this.holder = 'attempt';
    await this.session.artifacts.startVideo!(diagnosticCall(operation));
  }

  async stopAttemptVideo(operation: EngineCall, options?: { readonly discard?: boolean }): Promise<readonly SessionVideoSegment[]> {
    if (this.holder === 'attempt') this.holder = undefined;
    return this.session.artifacts.stopVideo!(operation, options);
  }

  async startSpan(name: string | undefined, operation: EngineCall): Promise<void> {
    const { startVideo, stopVideo } = this.session.artifacts;
    if (startVideo === undefined || stopVideo === undefined) {
      throw new ConfigurationError('UNSUPPORTED_CAPABILITY', `screen.startRecording(): target "${this.targetName}" has an engine that records no video`);
    }
    if (this.holder === 'attempt') {
      throw new ConfigurationError(
        'UNSUPPORTED_CAPABILITY',
        `screen.startRecording() cannot record while the test's video records, since the engine has one recorder; set video: 'off' on the test: test('...', { video: 'off' }, ...)`,
      );
    }
    if (this.holder !== undefined) {
      throw new TestError('INVALID_ARGUMENT', 'screen.startRecording(): a recording is already running; await screen.stopRecording() before starting another');
    }
    const index = this.spans + 1;
    const span: Span = { index, stem: `${String(index).padStart(3, '0')}-${fileStem(name)}` };
    this.holder = span;
    try {
      await startVideo(operation);
    } catch (cause) {
      this.holder = undefined;
      await stopVideo(operation).catch(() => undefined);
      throw cause;
    }
    this.spans = index;
  }

  async stopSpan(operation: EngineCall, sink: ArtifactSink): Promise<{ readonly ids: readonly string[]; readonly videos: readonly [RecordedVideo, ...RecordedVideo[]] }> {
    const span = this.holder;
    if (typeof span !== 'object') {
      throw new TestError('INVALID_ARGUMENT', 'screen.stopRecording(): no recording is running; call screen.startRecording() first');
    }
    this.holder = 'stopping';
    let segments: readonly SessionVideoSegment[];
    try {
      segments = await this.session.artifacts.stopVideo!(operation);
    } finally {
      if (this.holder === 'stopping') this.holder = undefined;
    }
    for (const segment of segments) if ('path' in segment) artifactFile(sink.dir, segment.path);
    const ids: string[] = [];
    const videos: RecordedVideo[] = [];
    for (const [position, segment] of segments.entries()) {
      if ('url' in segment) {
        const url = hostedVideoUrl(segment.url);
        if (url === undefined) {
          throw new EngineError('ENGINE_FAILURE', `the engine returned a video link that is not an http(s) URL: ${JSON.stringify(segment.url)}`, { retryable: false });
        }
        ids.push(sink.link(url, { mediaType: segment.mediaType, startedAt: segment.startedAt, recording: true }));
        videos.push({ url, mediaType: segment.mediaType, startedAt: segment.startedAt });
        continue;
      }
      const part = position === 0 ? '' : `-part${String(position + 1)}`;
      const relative = path.join('recordings', `${span.stem}${part}${path.extname(segment.path)}`);
      const absolute = path.join(sink.dir, relative);
      mkdirSync(path.dirname(absolute), { recursive: true });
      renameSync(path.join(sink.dir, segment.path), absolute);
      ids.push(sink.register('video', relative, { startedAt: segment.startedAt, recording: true }));
      videos.push({ path: absolute, startedAt: segment.startedAt });
    }
    const [first, ...rest] = videos;
    if (first === undefined) {
      throw new TestError('ACTION_FAILED', 'nothing was shown while recording');
    }
    return { ids, videos: [first, ...rest] };
  }
}

const recordingsBySession = new WeakMap<TargetSession, SessionRecordings>();

export function sessionRecordings(session: TargetSession, targetName: string): SessionRecordings {
  let recordings = recordingsBySession.get(session);
  if (recordings === undefined) {
    recordings = new SessionRecordings(session, targetName);
    recordingsBySession.set(session, recordings);
  }
  return recordings;
}

function fileStem(name: string | undefined): string {
  if (name !== undefined && typeof name !== 'string') {
    throw new TestError('INVALID_ARGUMENT', 'screen.startRecording(): name must be a string');
  }
  return (name ?? 'recording').replaceAll(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'recording';
}

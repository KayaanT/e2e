import { randomUUID } from 'node:crypto';
import { rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { callAborted, EngineError, type VideoSegment } from '@e2e-dev/core/engine';
import { stopProviderRecording } from './provider-recording.ts';
import type { LeaseRecording } from './provider.ts';
import type { AttemptVideo } from './video.ts';

const LATE_STOP_MS = 10_000;

export class ProviderVideo implements AttemptVideo {
  private started: LeaseRecording | undefined;
  private stopping: Promise<readonly VideoSegment[]> | undefined;
  private abandoned = false;

  constructor(
    private readonly record: (signal: AbortSignal) => Promise<LeaseRecording>,
    private readonly dir: string,
  ) {}

  async arm(_page: Page | null, signal: AbortSignal): Promise<void> {
    const started = await this.record(signal);
    if (!signal.aborted && !this.abandoned) {
      this.started = started;
      return;
    }
    await this.discard(started);
    throw signal.aborted ? callAborted(signal, 'video') : new EngineError('INVALID_STATE', 'the video started after its handle closed', { retryable: false });
  }

  async pageOpened(): Promise<void> {}

  async pageClosing(): Promise<void> {}

  async pageClosed(): Promise<void> {}

  stop(signal: AbortSignal): Promise<readonly VideoSegment[]> {
    const started = this.started;
    if (started === undefined) return Promise.resolve([]);
    const ended = (): void => {
      if (this.started === started) this.started = undefined;
    };
    this.stopping ??= this.stopLease(started, this.recordingDir(), signal, ended).then((segment) => [segment]).finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }

  async abandon(signal: AbortSignal): Promise<void> {
    this.abandoned = true;
    await this.stop(signal).catch(() => undefined);
  }

  private async discard(started: LeaseRecording): Promise<void> {
    const dir = this.recordingDir();
    await this.stopLease(started, dir, AbortSignal.timeout(LATE_STOP_MS)).catch(() => undefined);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    if (this.abandoned) await rmdir(this.dir).catch(() => undefined);
  }

  private stopLease(started: LeaseRecording, dir: string, signal: AbortSignal, ended: () => void = () => undefined): Promise<VideoSegment> {
    const { recording } = started;
    return stopProviderRecording({
      startedAt: recording.startedAt,
      stop: async (context) => {
        const result = await recording.stop(context);
        ended();
        return result;
      },
    }, {
      dir,
      provider: started.provider,
      leaseId: started.leaseId,
      signal,
    });
  }

  private recordingDir(): string {
    return path.join(this.dir, randomUUID().slice(0, 8));
  }
}

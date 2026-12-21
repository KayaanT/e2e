import { existsSync, mkdirSync, openAsBlob } from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { EngineError, type VideoFile, type VideoSegment } from '@e2e-dev/core/engine';
import type { WebScreencastOptions } from './options.ts';
import { currentViewport, message } from './support.ts';

export interface AttemptVideo {
  arm(page: Page | null, signal: AbortSignal): Promise<void>;
  pageOpened(page: Page): Promise<void>;
  pageClosing(): Promise<void>;
  pageClosed(): Promise<void>;
  stop(signal: AbortSignal): Promise<readonly VideoSegment[]>;
  abandon(signal: AbortSignal): Promise<void>;
}

interface Segment {
  readonly page: Page;
  readonly relative: string;
  readonly absolute: string;
  readonly startedAt: string;
  readonly framed: Promise<void>;
}

const FIRST_FRAME_WAIT_MS = 1_000;

export class VideoRecorder implements AttemptVideo {
  private armed = false;
  private current: Segment | null = null;
  private finished: { readonly path: string; readonly startedAt: string }[] = [];
  private count = 0;
  private lost: { readonly relative: string; readonly cause: unknown } | undefined;

  constructor(
    private readonly dir: string,
    private readonly options: WebScreencastOptions = {},
  ) {}

  async arm(page: Page | null): Promise<void> {
    if (page !== null && this.current === null) await this.begin(page);
    this.armed = true;
  }

  async pageOpened(page: Page): Promise<void> {
    if (this.armed) await this.begin(page);
  }

  pageClosing(): Promise<void> {
    return this.end();
  }

  pageClosed(): Promise<void> {
    return this.end(true);
  }

  abandon(): Promise<void> {
    this.armed = false;
    return this.end();
  }

  async stop(): Promise<readonly VideoFile[]> {
    await this.end();
    this.armed = false;
    const lost = this.lost;
    this.lost = undefined;
    if (lost !== undefined) {
      throw new EngineError(
        'ENGINE_FAILURE',
        `video segment ${lost.relative} could not be finalized: ${message(lost.cause)}`,
        { retryable: false, cause: lost.cause },
      );
    }
    return Promise.all(this.finished.splice(0).map(async ({ path: file, startedAt }) => ({ data: await openAsBlob(file, { type: 'video/webm' }), startedAt })));
  }

  private async begin(page: Page): Promise<void> {
    await this.end();
    this.count += 1;
    const name = this.count === 1 ? 'video' : `video-part${String(this.count)}`;
    const relative = `${name}.webm`;
    const absolute = path.join(this.dir, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    const { quality } = this.options;
    const size = this.options.size ?? await currentViewport(page);
    let framedOnce: () => void = () => undefined;
    const framed = new Promise<void>((resolve) => (framedOnce = resolve));
    await page.screencast.start({
      path: absolute,
      size: { width: size.width, height: size.height },
      ...(quality === undefined ? {} : { quality }),
      onFrame: () => framedOnce(),
    });
    this.current = { page, relative, absolute, startedAt: new Date().toISOString(), framed };
  }

  private async end(closed = false): Promise<void> {
    const segment = this.current;
    if (segment === null) return;
    this.current = null;
    if (!closed) await waitForFrame(segment, FIRST_FRAME_WAIT_MS);
    try {
      await segment.page.screencast.stop();
    } catch (cause) {
      if (!existsSync(segment.absolute)) {
        if (closed) return;
        this.lost ??= { relative: segment.relative, cause };
        return;
      }
    }
    if (existsSync(segment.absolute)) {
      this.finished.push({ path: segment.absolute, startedAt: segment.startedAt });
    }
  }
}

async function waitForFrame(segment: Segment, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([segment.framed, new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
  } finally {
    clearTimeout(timer);
  }
}

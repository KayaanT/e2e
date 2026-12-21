import { existsSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import type { ToolSet } from 'ai';
import { z } from 'zod';
import type { EngineCall, SessionVideoSegment } from '@e2e-dev/core/lib/engine/surface';
import { artifactFile } from '@e2e-dev/core/lib/run/artifacts';

export interface SessionRecorderOptions {
  readonly beforeStart?: () => void;
  readonly startVideo: (operation: EngineCall) => Promise<void>;
  readonly stopVideo: (operation: EngineCall) => Promise<readonly SessionVideoSegment[]>;
  readonly attemptDir: string;
  readonly outDir: string;
  readonly operation: (timeoutMs: number) => EngineCall;
  readonly timeoutMs: number;
  readonly closeName?: string | undefined;
}

export interface FinishedRecording {
  readonly index: number;
  readonly name: string | undefined;
  readonly files: readonly string[];
  readonly startedAt: string;
  readonly durationMs: number;
}

interface ActiveRecording {
  readonly index: number;
  readonly name: string | undefined;
  readonly startedAt: Date;
  stopped?: { readonly segments: readonly SessionVideoSegment[]; readonly at: number };
}

export class SessionRecorder {
  private active: ActiveRecording | undefined;
  private count = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private closing = false;
  private savedOnClose: FinishedRecording | undefined;

  constructor(private readonly options: SessionRecorderOptions) {}

  get isRecording(): boolean {
    return this.active !== undefined;
  }

  start(name: string | undefined): Promise<string> {
    return this.serial(async () => {
      if (this.active !== undefined) {
        return `${describe(this.active)} is already running since ${this.active.startedAt.toISOString()}; stop_recording ends it.`;
      }

      this.options.beforeStart?.();

      try {
        await this.options.startVideo(this.options.operation(this.options.timeoutMs));
      } catch (cause) {
        await this.options.stopVideo(this.options.operation(this.options.timeoutMs)).catch(() => undefined);
        throw cause;
      }
      this.count += 1;
      this.active = { index: this.count, name, startedAt: new Date() };
      return `${describe(this.active)} started. Act as usual; stop_recording saves the video, and ${this.options.closeName ?? 'close_session'} saves one still running.`;
    });
  }

  stop(): Promise<FinishedRecording | undefined> {
    return this.serial(async () => {
      const active = this.active;
      if (active === undefined) return undefined;
      if (active.stopped === undefined) {
        const at = Date.now();
        active.stopped = { segments: await this.options.stopVideo(this.options.operation(this.options.timeoutMs)), at };
      }
      const { segments, at } = active.stopped;
      try {
        for (const segment of segments) if ('path' in segment) artifactFile(this.options.attemptDir, segment.path);
      } catch (refused) {
        this.active = undefined;
        throw refused;
      }
      const files = segments.map((segment, position) => this.keep(active, segment, position));
      this.active = undefined;
      const startedAt = segments[0]?.startedAt ?? active.startedAt.toISOString();
      const recording = {
        index: active.index,
        name: active.name,
        files,
        startedAt,
        durationMs: Math.max(0, at - Date.parse(startedAt)),
      };

      if (this.closing) {
        this.savedOnClose = recording;
      }

      return recording;
    });
  }

  async saveOnClose(): Promise<string | undefined> {
    this.closing = true;

    await this.stop();
    return this.savedOnClose === undefined ? undefined : describeRecording(this.savedOnClose);
  }

  private serial<T>(body: () => Promise<T>): Promise<T> {
    const run = this.queue.then(body, body);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private keep(recording: ActiveRecording, segment: SessionVideoSegment, position: number): string {
    if (!('path' in segment)) return segment.url;
    const stem = [String(recording.index), recording.name, position === 0 ? undefined : `part${String(position + 1)}`]
      .filter((part) => part !== undefined)
      .join('-');
    const destination = path.join(this.options.outDir, `${stem}${path.extname(segment.path)}`);
    const source = artifactFile(this.options.attemptDir, segment.path);
    if (!existsSync(source) && existsSync(destination)) return destination;
    mkdirSync(this.options.outDir, { recursive: true });
    renameSync(source, destination);
    return destination;
  }
}

export function describeRecording(recording: FinishedRecording): string {
  const seconds = (recording.durationMs / 1000).toFixed(1);
  const lines = [`${describe(recording)} stopped after ${seconds} s.`];
  if (recording.files.length === 0) {
    lines.push('The engine wrote no video: nothing was shown while it ran.');
  } else if (recording.files.length > 1) {
    lines.push(`${String(recording.files.length)} files, one per page the surface showed; they play in this order:`);
  }
  for (const file of recording.files) lines.push(`- ${file}`);
  return lines.join('\n');
}

function describe(recording: { readonly index: number; readonly name: string | undefined }): string {
  return `Recording ${String(recording.index)}${recording.name === undefined ? '' : ` "${recording.name}"`}`;
}

export type RecordingControls = Pick<SessionRecorder, 'start' | 'stop'>;

export function recordingTools(recorder: RecordingControls): ToolSet {
  return {
    start_recording: {
      description:
        'Start recording a video of the app, for a person to watch: a demo for a pull request, or evidence of a bug. Everything on screen until stop_recording is in it, unmasked. One recording at a time; start and stop as many as you need.',
      inputSchema: z.object({
        name: z
          .string()
          .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'letters, digits, "-", and "_" only')
          .max(64)
          .optional()
          .describe('Short name for the file, e.g. "checkout-flow"'),
      }).strict(),
      execute: async (args: { name?: string | undefined }) => recorder.start(args.name),
    },
    stop_recording: {
      description:
        'Stop the running recording and save it: returns the absolute path of each video file, ready to attach to a pull request.',
      inputSchema: z.object({}).strict(),
      execute: async () => {
        const recording = await recorder.stop();
        return recording === undefined ? 'Nothing is recording; start_recording starts a recording.' : describeRecording(recording);
      },
    },
  };
}

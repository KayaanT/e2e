import { tmpdir } from 'node:os';
import type { Engine, EngineApp } from '@e2e-dev/core/lib/engine/index';
import { createHandleSession, type SessionEvent } from '@e2e-dev/core/lib/engine/session';
import type { TargetSession } from '@e2e-dev/core/lib/engine/surface';

export interface OpenEngineSessionOptions {
  readonly targetName?: string;
  readonly artifactsDir?: string;
  readonly traced?: boolean;
  readonly onEvent?: (event: SessionEvent) => void;
  readonly redact?: (text: string) => string;
  readonly app?: EngineApp;
  readonly signal?: AbortSignal;
}

export async function openEngineSession(engine: Engine, options: OpenEngineSessionOptions = {}): Promise<TargetSession> {
  const signal = options.signal ?? new AbortController().signal;
  const worker = engine.start === undefined
    ? { launch: async () => ({ dispose: async () => undefined }), dispose: async () => undefined }
    : await engine.start({ app: options.app ?? { declared: {} }, projectRoot: process.cwd(), headed: false, signal, onEvent: () => undefined });
  const { session, open } = createHandleSession({
    engine,
    targetName: options.targetName ?? 'fake',
    artifactsDir: options.artifactsDir ?? tmpdir(),
    ...(options.traced === undefined ? {} : { traced: options.traced }),
    ...(options.onEvent === undefined ? {} : { onEvent: options.onEvent }),
    ...(options.redact === undefined ? {} : { redact: options.redact }),
  });
  try {
    await open(worker, { signal });
    return session;
  } catch (cause) {
    await session.close({ origin: 'test', signal: AbortSignal.timeout(1_000), timeoutMs: 1_000 });
    throw cause;
  }
}

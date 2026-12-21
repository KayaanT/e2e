import type { EngineStorageData, EngineRuntime } from '../engine/index.ts';
import { diagnosticCall, type TargetSession, type EngineCall, type SessionVideoSegment } from '../engine/surface.ts';
import type { ResolvedConfig, ResolvedTarget } from '../config/resolve.ts';
import { ConfigurationError, InfrastructureError, translateEngineError } from '../internal/errors.ts';
import { DebugTrace } from '../internal/debug.ts';
import { engineApp } from '../config/app.ts';
import { abortError, cancelledError, NEVER_ABORTS, waitAtMost, withAbort, withScopedBudget } from '../internal/time.ts';
import { createHandleSession, type SessionEvent } from '../engine/session.ts';
import type { ArtifactSink } from './client.ts';
import { adoptSecrets, registerDerivedSecrets, releaseSessionLedger, resolveSecretValue, sessionLedger, type SavedSecrets } from './secrecy.ts';
import { EngineError } from '../engine/contract.ts';
import { hostedVideoUrl } from '../internal/urls.ts';
import { availability, type ReserveHost } from './reservations.ts';
import { sessionRecordings } from './recordings.ts';

export interface EngineHostOptions {
  readonly config: ResolvedConfig;
  readonly target: ResolvedTarget;
  readonly headed: boolean;
  readonly resource?: unknown;
  readonly overrides?: object | undefined;
  readonly reserveHost: ReserveHost;
  readonly track?: (work: Promise<unknown>) => void;
  readonly interruptSignal: AbortSignal;
  readonly debug?: DebugTrace;
  readonly onEvent?: ((event: SessionEvent) => void) | undefined;
}

type VideoPolicy = 'required' | 'best-effort';

export interface SessionPlan {
  readonly onEvent?: EngineHostOptions['onEvent'];
  readonly holdSecrets?: SessionClose['holdSecrets'];
  readonly overrides?: object | undefined;
  readonly attemptId: string;
  readonly session: RestoredState | (() => Promise<RestoredState>) | undefined;
  readonly traced: boolean;
  readonly video: VideoPolicy | undefined;
  readonly onVideoUnavailable?: () => void;
}

export interface RestoredState {
  readonly state: EngineStorageData;
  readonly secrets: SavedSecrets;
  readonly check?: () => void;
}

export interface SessionClose {
  readonly holdSecrets?: ((release: () => void) => void) | undefined;
  readonly video: { readonly policy: VideoPolicy; readonly keep: boolean } | undefined;
}

export class EngineHost {
  readonly target: ResolvedTarget;
  readonly interruptSignal: AbortSignal;
  readonly debug: DebugTrace;
  private runtime: Promise<EngineRuntime> | undefined;
  private acquisition?: Promise<EngineRuntime>;
  private failure?: 'startup' | 'isolation';
  private closing: Promise<void> | undefined;

  constructor(private readonly options: EngineHostOptions) {
    this.target = options.target;
    this.interruptSignal = options.interruptSignal;
    this.debug = options.debug ?? new DebugTrace(false);
  }

  private get config(): ResolvedConfig {
    return this.options.config;
  }

  private op(timeoutMs: number, signal: AbortSignal): EngineCall {
    return { signal, timeoutMs, origin: 'test' };
  }

  start(): Promise<EngineRuntime> {
    if (this.runtime) return this.runtime;
    const engine = this.target.engine;
    this.runtime = this.debug.time('engine.start', () =>
      this.lifecycle(
        `starting engine ${engine.name}`,
        this.config.launchTimeout,
        'LAUNCH_TIMEOUT',
        this.interruptSignal,
        async (signal) => {
          this.acquisition = this.startRuntime(signal);
          const runtime = await this.acquisition;
          if (typeof runtime !== 'object' || runtime === null || typeof runtime.launch !== 'function' || typeof runtime.dispose !== 'function') {
            throw new EngineError('ENGINE_FAILURE', `engine ${engine.name}: start() must return { launch, dispose }. Replace worker.open() with runtime.launch()`, { retryable: false });
          }
          return runtime;
        },
      ),
    );
    this.runtime.catch(() => {
      this.failure = 'startup';
    });
    return this.runtime;
  }

  private async startRuntime(signal: AbortSignal): Promise<EngineRuntime> {
    const { engine } = this.target;
    if (!engine.start) return { launch: async () => ({ dispose: async () => undefined }), dispose: async () => undefined };
    return engine.start({
      app: engineApp(this.target.app),
      projectRoot: this.config.projectRoot,
      ...(this.options.overrides === undefined ? {} : { overrides: this.options.overrides }),
      getReservedResources: async (launchSignal) => {
        const reservation = this.options.reserveHost(engine.name, this.target.name);
        try {
          return (await availability(reservation, engine.name, launchSignal)).reservedResources;
        } finally {
          reservation.release();
        }
      },
      ...(this.options.resource === undefined ? {} : { resource: this.options.resource }),
      headed: this.options.headed,
      signal,
      onEvent: (event) => this.options.onEvent?.(event),
    });
  }

  get startupFailed(): boolean {
    return this.failure === 'startup';
  }

  get needsReplacement(): boolean {
    return this.failure === 'isolation';
  }

  retire(): void {
    this.failure ??= 'isolation';
  }

  private checkAvailable(): void {
    if (this.needsReplacement) throw new InfrastructureError('ENGINE_FAILURE', 'cannot open another context on this runtime after an unfinished launch or failed cleanup');
  }

  private async lifecycle<T>(
    label: string,
    timeoutMs: number,
    code: 'LAUNCH_TIMEOUT' | 'CLEANUP_TIMEOUT',
    parent: AbortSignal,
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    try {
      return await withScopedBudget(timeoutMs, parent, () => new InfrastructureError(code, `${label} timed out`), async (signal) => {
        if (code === 'LAUNCH_TIMEOUT' && signal.aborted) throw abortError(signal, cancelledError);
        const work = run(signal);
        this.options.track?.(work);
        if (code === 'CLEANUP_TIMEOUT') return work;
        try {
          return await withAbort(work, signal, cancelledError);
        } catch (cause) {
          if (parent.aborted) await waitAtMost(work.catch(() => undefined), this.config.cleanupTimeout);
          throw cause;
        }
      });
    } catch (cause) {
      throw translateEngineError(cause, ` while ${label}`);
    }
  }

  dispose(options: { readonly reuseSignal?: AbortSignal } = {}): Promise<void> {
    return this.closing ??= this.disposeRuntime(options);
  }

  private async disposeRuntime(options: { readonly reuseSignal?: AbortSignal }): Promise<void> {
    const started = this.runtime;
    if (started === undefined) return;
    await started.catch(() => undefined);
    const acquisition = this.acquisition;
    if (!acquisition) return;
    await this.lifecycle(
      'disposing the engine runtime',
      this.config.cleanupTimeout,
      'CLEANUP_TIMEOUT',
      NEVER_ABORTS,
      async (signal) => {
        const runtime = await acquisition.catch(() => undefined);
        if (typeof runtime !== 'object' || runtime === null) return;
        const timeoutMs = this.config.cleanupTimeout;
        if (typeof runtime.dispose === 'function') {
          await runtime.dispose({ signal, timeoutMs, ...(this.failure !== undefined || options.reuseSignal === undefined ? {} : { reuseSignal: options.reuseSignal }) });
        }
      },
    );
  }

  async launchSession(
    plan: SessionPlan,
    artifactsDir: string,
    signal: AbortSignal,
    onCleanupFailure: (cause: unknown) => void,
  ): Promise<TargetSession> {
    const runtime = await this.start();
    this.checkAvailable();
    const engine = this.target.engine;
    const restore = plan.session;
    const { video } = plan;
    const { session, open } = createHandleSession({
      engine,
      targetName: this.target.name,
      artifactsDir,
      traced: plan.traced,
      ...(this.debug.enabled ? { onTiming: this.debug.record.bind(this.debug) } : {}),
      onEvent: plan.onEvent ?? this.options.onEvent,
      redact: (text) => sessionLedger(session, this.config.allSecrets).redact(text),
    });
    const launch = <T>(label: string, run: (launchSignal: AbortSignal) => Promise<T>) =>
      this.lifecycle(label, this.config.launchTimeout, 'LAUNCH_TIMEOUT', signal, run);
    const launchOp = (launchSignal: AbortSignal) => this.op(this.config.launchTimeout, launchSignal);
    let opening = false;
    try {
      const basicAuth = this.target.app.basicAuth === undefined
        ? undefined
        : await launch('resolving app.basicAuth', (launchSignal) => withAbort(this.resolveBasicAuth(session), launchSignal, cancelledError));
      await this.debug.time('session.launch', () =>
        launch(`opening a handle on engine ${engine.name}`, async (launchSignal) => {
          this.checkAvailable();
          opening = true;
          try {
            await open(runtime, {
              id: plan.attemptId, signal: launchSignal,
              ...(plan.overrides === undefined ? {} : { overrides: plan.overrides }),
              ...(basicAuth === undefined ? {} : { basicAuth }),
            });
          } finally {
            opening = false;
          }
        }),
      );
      if (restore !== undefined) {
        const { restoreState } = session;
        if (restoreState === undefined) {
          throw new ConfigurationError('UNSUPPORTED_CAPABILITY', `target "${this.target.name}" has no engine storage capability for session restore: the handle engine ${engine.name} opened declares no storage`);
        }
        const saved = typeof restore === 'function' ? await restore() : restore;
        saved.check?.();
        adoptSecrets(sessionLedger(session, this.config.allSecrets), saved.secrets);
        await launch('restoring the session', (launchSignal) => restoreState(saved.state, diagnosticCall(launchOp(launchSignal))));
      }
      if (video !== undefined && session.artifacts.startVideo === undefined) plan.onVideoUnavailable?.();
      if (video !== undefined && session.artifacts.startVideo !== undefined) {
        const recordings = sessionRecordings(session, this.target.name);
        const starting = launch('starting the video', (launchSignal) => recordings.startAttemptVideo(launchOp(launchSignal)));
        if (video === 'required') await starting;
        else await starting.catch(() => undefined);
      }
    } catch (cause) {
      if (opening) this.retire();
      await this.endAttempt(session, plan.holdSecrets).catch(onCleanupFailure);
      throw cause;
    }
    return session;
  }

  private async resolveBasicAuth(session: TargetSession): Promise<{ username: string; password: string } | undefined> {
    const declared = this.target.app.basicAuth;
    if (declared === undefined) return undefined;
    const ledger = sessionLedger(session, this.config.allSecrets);
    const { username } = declared;
    const name = typeof declared.password === 'string' ? `${this.target.name}.basicAuth.password` : declared.password.name;
    const password =
      typeof declared.password === 'string' ? declared.password : await resolveSecretValue(declared.password, this.config, ledger);
    const encoded = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
    registerDerivedSecrets(name, [password, encoded, encoded.replace(/=+$/, '')], ledger);
    return { username, password };
  }

  settleAttempt(session: TargetSession, options?: { readonly refreshFacts: boolean }): Promise<void> {
    return withScopedBudget(
      this.config.cleanupTimeout,
      this.interruptSignal,
      () => new InfrastructureError('CLEANUP_TIMEOUT', 'settling the attempt timed out'),
      (signal) => session.settle(this.op(this.config.cleanupTimeout, signal), options),
    );
  }

  private endAttempt(session: TargetSession, holdSecrets: SessionClose['holdSecrets']): Promise<void> {
    return this.lifecycle(
      'disposing the handle',
      this.config.cleanupTimeout,
      'CLEANUP_TIMEOUT',
      NEVER_ABORTS,
      (signal) => session.close(this.op(this.config.cleanupTimeout, signal)),
    ).catch((cause: unknown) => {
      this.retire();
      throw cause;
    }).finally(() => {
      const release = (): void => releaseSessionLedger(session);
      if (holdSecrets === undefined) release();
      else holdSecrets(release);
    });
  }

  async closeSession(
    session: TargetSession,
    close: SessionClose,
    artifactSink: ArtifactSink,
    failure: (cause: unknown) => void,
  ): Promise<void> {
    const { video } = close;
    await this.stopRunningRecording(session, artifactSink, failure);
    if (session.artifacts.stopVideo !== undefined && video !== undefined) {
      const recordings = sessionRecordings(session, this.target.name);
      await this.stopVideo(video.policy, failure, async (operation) => {
        const segments = await recordings.stopAttemptVideo(operation, { discard: !video.keep });
        if (video.keep) registerVideos(artifactSink, segments);
      });
    }
    try {
      await this.debug.time('session.close', () => this.endAttempt(session, close.holdSecrets));
    } catch (cause) {
      failure(cause);
    }
  }

  async stopRunningRecording(
    session: TargetSession,
    artifactSink: ArtifactSink,
    failure: (cause: unknown) => void,
  ): Promise<void> {
    const recordings = sessionRecordings(session, this.target.name);
    if (!recordings.spanRunning) return;
    try {
      await this.lifecycle(
        'stopping the recording',
        this.config.cleanupTimeout,
        'CLEANUP_TIMEOUT',
        NEVER_ABORTS,
        (signal) => recordings.stopSpan(this.op(this.config.cleanupTimeout, signal), artifactSink),
      );
    } catch (cause) {
      failure(cause);
    }
  }

  private async stopVideo(
    policy: VideoPolicy,
    failure: (cause: unknown) => void,
    stop: (operation: EngineCall) => Promise<void>,
  ): Promise<void> {
    try {
      await this.lifecycle(
        'stopping the video',
        this.config.cleanupTimeout,
        'CLEANUP_TIMEOUT',
        NEVER_ABORTS,
        (signal) => stop(this.op(this.config.cleanupTimeout, signal)),
      );
    } catch (cause) {
      if (policy !== 'required') return;
      failure(cause);
    }
  }

}

function registerVideos(sink: ArtifactSink, segments: readonly SessionVideoSegment[]): void {
  const rejected: string[] = [];
  for (const segment of segments) {
    if ('path' in segment) {
      sink.register('video', segment.path, { startedAt: segment.startedAt });
      continue;
    }
    const url = hostedVideoUrl(segment.url);
    if (url === undefined) rejected.push(JSON.stringify(segment.url));
    else sink.link(url, { mediaType: segment.mediaType, startedAt: segment.startedAt });
  }
  if (rejected.length > 0) {
    throw new EngineError('ENGINE_FAILURE', `the engine returned a video link that is not an http(s) URL: ${rejected.join(', ')}`, { retryable: false });
  }
}

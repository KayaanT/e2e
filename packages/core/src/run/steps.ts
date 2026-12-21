import { AsyncLocalStorage } from 'node:async_hooks';
import { AgentError, isAgentError } from '../agent/error.ts';
import type { ReplayHandOffReason } from '../agent/executor.ts';
import type { CacheWrite, TraceStep } from '../cache/context.ts';
import type { TraceReplayMissReason } from '../cache/decide.ts';
import { MAX_TRACE_DESCRIPTOR_CHARS, type RecordedModel, type DerivedReason } from '../cache/trace.ts';
import { readRecordedModel } from '../cache/trace-fields.ts';
import { bound } from '../internal/text.ts';
import { markAbandonedRejection, relocateStack } from '../internal/abandoned.ts';
import { withAiTraceStep } from '../internal/ai-trace.ts';
import { asEngineError, classifyError, reportedCause, serializeError, TestError, withHint, type E2EError, type SerializedError } from '../internal/errors.ts';
import { timestamp } from '../internal/ids.ts';
import { abortError, cancelledError, withAbort } from '../internal/time.ts';
import { sourceLocation, type SourceLocation } from '../internal/source.ts';
import type { PhaseTimeout } from './budget.ts';
import type { AppLogEntry, AppLogSource } from '../engine/surface.ts';
import { APP_LOG_LIMITS } from '../engine/session-routes.ts';
import type { AppEvent } from '../engine/surface.ts';
import { MAX_EVENT_DETAIL_CHARS, type STEP_KINDS, type StepEvent } from './step-event.ts';
import { compareScreens, type ScreenText, type StepScreen } from './step-screens.ts';
import { readSignal } from './operation-scope.ts';
import { processSecrets, redactError, registerProviderKeys } from './secrecy.ts';
import { redactedCopy } from './redact-opening.ts';
import { AppLogStore } from './log-stream.ts';

export { MAX_EVENT_DETAIL_CHARS, type StepEvent };

export const TEST_STEP_API = 'test.step';

export type StepKind = (typeof STEP_KINDS)[number];

/** Required accounting for every agent step. */
export interface StepMetrics {
  modelCalls: number;
  actionSteps: number;
  observationBytes: number;
  contextBytes: number;
  ledgerBytes: number;
  /** Largest masked image sent to the model in this step, in bytes. */
  pixelBytes?: number;
}

/**
 * Why a vision step fell back to tree-only input. Pixel evidence degrades
 * rather than failing the step.
 */
export type VisionDegradation = 'MASKING_UNPROVEN' | 'UNSUPPORTED_CAPABILITY';

/** Model provenance and usage for one model-backed step. */
export interface StepModelInfo {
  provider: string;
  model: string;
  endpoint: string;
  adapterVersion: string;
  policyVersion: string;
  calls: number;
  tokenAccounting: 'provider' | 'adapter-upper-bound';
  peakTokensPerCall: number;
  inputTokens: number;
  outputTokens: number;
  /**
   * Input tokens the provider served from its prompt cache and wrote to it,
   * summed over the step's calls; present only when the provider reports the
   * split. Cached reads are part of `inputTokens`, not in addition to it.
   */
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  estimatedCostUsd?: number;
}

/**
 * How the trace cache participated in one agent step. `self-finalized` means
 * the full trace replayed and the step passed with zero model calls;
 * `agent-concluded` means a replayed prefix handed the step to the executor;
 * `missed` means the executor ran the step from the top, or under
 * `cache.strict` that the step failed without reaching the executor
 * (`replayedActions` says how far a replay got).
 */
export interface StepCacheInfo {
  mode: 'self-finalized' | 'agent-concluded' | 'missed';
  /** The miss or hand-off reason token; absent on `self-finalized`. */
  reason?: TraceReplayMissReason | ReplayHandOffReason;
  /**
   * On a `gap` at a typed value: the rule that made the value this run's
   * data rather than the flow's. Absent for a gap at a project tool.
   */
  derived?: DerivedReason;
  /**
   * Why a passing step that ran live was still not recorded, when the cause
   * is the call itself: `param-collision` when a `unique()` value equals, is
   * spelled inside, or is the encoded form of another param's value, so the
   * recording could not tell which param a recorded input came from.
   */
  notRecorded?: 'param-collision';
  replayedActions: number;
  totalActions: number;
  /** The step's cache key, which names its entry file (`<cache.dir>/<entry>.json` in the file store). */
  entry?: string;
  /**
   * Why the replay missed or handed off, past what the reason token says:
   * the recorded action it stopped at and what went wrong there, or the
   * screen the recording started on against the one the step did.
   */
  detail?: string;
  /** Configured model when the consulted entry was recorded; absent on older entries. */
  recordedBy?: RecordedModel;
}

/** The cache detail as the report keeps it: what `agent.act()` returns, and what became of the recording once the attempt settled. */
export type StepCacheRecord = StepCacheInfo & {
  /** Set when the attempt ends, so a step's own `result.cache` never has it; see `CacheWrite`. */
  write?: CacheWrite;
};

export interface StepAgentDetails {
  metrics?: StepMetrics;
  model?: StepModelInfo;
  cache?: StepCacheInfo;
  observationRevision?: string;
  observationTruncated?: boolean;
  explanation?: string;
  visionInput?: boolean;
  visionDegraded?: VisionDegradation;
  visionOnly?: boolean;
  turns?: StepTurn[];
}

/**
 * One model turn of an agent step, as the report keeps it: the tool calls
 * the model made and what came back, each bounded. Enough to read why the
 * step ended where it did without the full transcript.
 */
export interface StepTurn {
  /** One-based turn number within the step. */
  index: number;
  /** `tap({"target":"n19"})`, one per tool call, arguments clipped. */
  calls: string[];
  /** The tool results of the turn, clipped; a screen diff reads as its first lines. */
  outcome: string;
}

/** A completed operation. Each recorder assigns its own identity, timing origin and attachments. */
export interface StepResult {
  status: 'passed' | 'failed' | 'blocked' | 'timed-out' | 'cancelled';
  durationMs: number;
  observationRevision?: string;
  /** True when at least one semantic observation in the step was truncated. */
  observationTruncated?: boolean;
  explanation?: string;
  visionInput?: boolean;
  visionDegraded?: VisionDegradation;
  visionOnly?: boolean;
  viewport?: { width: number; height: number; scale: number };
  metrics?: StepMetrics;
  cache?: StepCacheRecord;
  /** The model turns of an agent step, most recent last, bounded. */
  turns?: StepTurn[];
  model?: StepModelInfo;
  /** The configured agent an agent step ran with, by name. */
  agent?: string;
  error?: SerializedError;
}

export interface StepRecord extends StepResult {
  id: string;
  index: number;
  kind: StepKind;
  api: string;
  label: string;
  /**
   * The context the step ran on, when it is not the test's own: one the test
   * made beside it with `launch()`, by its name. Absent for a step
   * of the test's own session.
   */
  actor?: string;
  /** The index of the `test.step` the step ran inside; absent for a step outside one. */
  parent?: number;
  /** The test line the step was called from; absent when no project line was on the stack. */
  source?: SourceLocation;
  startedAt: string;
  events: StepEvent[];
  /** The hook the step ran in; absent for a step of the test body. */
  phase?: StepPhase;
  /** How the last screen the step saw differs from the step before's; absent when it saw none. */
  screen?: StepScreen;
  artifacts: string[];
}

export function isOwnStep(step: Pick<StepRecord, 'actor'>): boolean {
  return step.actor === undefined;
}

/** The hooks a step can run in outside the test body. */
export type StepPhase = 'beforeEach' | 'afterEach';

/** The work a running agent step can be waiting on; see `StepProgressFact`. */
export type StepActivity = 'observe' | 'model' | 'action';

export type StepProgressFact =
  | {
      readonly phase: 'start';
      readonly kind: StepKind;
      readonly api: string;
      readonly label: string;
      /** Where the test called the step, as its record has it; absent when the call site is not in the project. */
      readonly source?: SourceLocation;
    }
  | {
      readonly phase: 'end';
      readonly kind: StepKind;
      readonly api: string;
      readonly label: string;
      readonly status: StepRecord['status'];
      readonly durationMs: number;
      readonly modelCalls: number;
      /** How the trace cache took part, as the finished step records it; absent when the cache was not consulted. */
      readonly cache?: Pick<StepCacheInfo, 'mode' | 'reason'>;
      /** The same redacted error the finished step records. */
      readonly error?: SerializedError;
      readonly explanation?: string;
    }
  | { readonly phase: 'event'; readonly api: string; readonly event: StepEvent }
  | { readonly phase: 'activity'; readonly api: string; readonly activity: StepActivity }
  | { readonly phase: 'replay'; readonly api: string; readonly active: boolean };

export interface StepRunOptions {
  readonly verifies?: boolean;
  readonly agent?: string | undefined;
}

function failedStatus(error: { readonly code: string }, cause: unknown): StepRecord['status'] {
  if (error.code === 'CANCELLED') return 'cancelled';
  return isAgentError(cause) && cause.blocked ? 'blocked' : 'failed';
}

function modelFailure(cause: unknown, redact: (text: string) => string): AgentError | undefined {
  if (!isAgentError(cause)) return undefined;
  if (cause.code !== 'MODEL_PROVIDER_FAILED' && cause.code !== 'CONTEXT_OVERFLOW' && cause.code !== 'MODEL_OUTPUT_INVALID') {
    return undefined;
  }
  const error = new AgentError(cause.code, redact(cause.explanation), {
    blocked: cause.blocked,
    ...(cause.screenshot === undefined ? {} : { screenshot: redact(cause.screenshot) }),
  });
  if (typeof cause.stack === 'string') error.stack = redact(cause.stack);
  else delete error.stack;
  return error;
}

export interface StepRecorderOptions {
  readonly maxEventsPerStep?: number;
  readonly onProgress?: (progress: StepProgressFact, record: StepRecord) => void;
  readonly projectRoot?: string;
  readonly redact?: (text: string) => string;
  readonly redactCut?: (text: string) => string;
  readonly signal?: AbortSignal;
  readonly redactThrown?: boolean;
  readonly hold?: RecorderHold;
  readonly appLogs?: AppLogStore;
}

type RecorderHold = {
  readonly ask: (request: StepHoldRequest, signal: AbortSignal) => Promise<void>;
  readonly steps: boolean;
};

/** A step or pause about to wait at `StepRecorderOptions.hold`: what the person stepping through the test is shown. */
export interface StepHoldRequest {
  /**
   * The kind of wait. `step` means a step is held before it runs. `pause`
   * means the test has reached `screen.pause()`.
   */
  readonly kind: 'step' | 'pause';
  /** Expected position in the trace, from 1. A pause uses 0. */
  readonly number: number;
  readonly api: string;
  /** Already redacted. */
  readonly label: string;
  readonly source?: SourceLocation;
}

interface HeldCall {
  readonly group: ActiveGroup | undefined;
  readonly kind: StepKind;
  readonly api: string;
  readonly label: string;
  readonly stack: string | undefined;
  readonly options: StepRunOptions;
  readonly cancel: AbortController;
  promise: Promise<unknown>;
}

interface HeldPause {
  readonly api: string;
  readonly owner: string;
  readonly stack: string | undefined;
  readonly cancel: AbortController;
  promise: Promise<void>;
}

const STEP_STACK_FRAMES = 20;

function stepStack(projectRoot: string | undefined): string | undefined {
  if (projectRoot === undefined) return undefined;
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = STEP_STACK_FRAMES;
  try {
    return new Error().stack;
  } finally {
    Error.stackTraceLimit = limit;
  }
}

/**
 * One line the app logged during an attempt, redacted and bounded: where it
 * came from, how bad it was, when, and the index of the step that was running
 * (else the one that started last); absent before the attempt's first step.
 */
export interface AppLogRecord {
  readonly source: AppLogSource;
  readonly level: Exclude<AppLogEntry['level'], 'debug'>;
  readonly text: string;
  readonly at: string;
  readonly step?: number;
}

const MAX_QUOTED_LABEL_CHARS = 80;
const KEPT_APP_LOG_CHARS = 4_096;

function quoted(label: string): string {
  return `"${label.length > MAX_QUOTED_LABEL_CHARS ? `${label.slice(0, MAX_QUOTED_LABEL_CHARS - 3)}...` : label}"`;
}

function callName(step: { readonly api: string; readonly label: string }): string {
  return step.label === '' ? step.api : `${step.api} ${quoted(step.label)}`;
}

export interface StepGroupOptions {
  readonly passesThrough?: (thrown: unknown) => boolean;
  readonly signal?: AbortSignal;
}

class FailedSources {
  private readonly objects = new WeakMap<object, SourceLocation>();
  private readonly primitives = new Map<unknown, SourceLocation>();

  set(thrown: unknown, source: SourceLocation): void {
    if (isWeakKey(thrown)) this.objects.set(thrown, source);
    else this.primitives.set(thrown, source);
  }

  get(thrown: unknown): SourceLocation | undefined {
    const own = this.of(thrown);
    if (own !== undefined || !isWeakKey(thrown)) return own;
    const cause = reportedCause(thrown);
    return isWeakKey(cause) ? this.objects.get(cause) : undefined;
  }

  private of(thrown: unknown): SourceLocation | undefined {
    return isWeakKey(thrown) ? this.objects.get(thrown) : this.primitives.get(thrown);
  }
}

function isWeakKey(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

interface ActiveStep {
  readonly record: StepRecord;
  completion?: TraceStep;
  readonly group: ActiveGroup | undefined;
  readonly owner: string;
  readonly stack?: string;
  pending?: Promise<unknown>;
  abandoned?: true;
  named?: { readonly reason: Error; readonly error: Error };
  seenScreen?: () => ScreenText | undefined;
  failedInside?: FailedSources;
}

interface ActiveGroup extends ActiveStep {
  readonly rethrown: Set<unknown>;
  readonly inside: Set<Promise<unknown>>;
}

interface StepScope {
  readonly record?: StepRecord;
  readonly group?: ActiveGroup;
}

const scopes = new AsyncLocalStorage<ReadonlyMap<symbol, StepScope>>();

export class StepRecorder {
  private readonly steps: StepRecord[] = [];
  private readonly scopeKey = Symbol('StepRecorder');
  phase: StepPhase | undefined = undefined;
  owner = 'the test body';
  holdable = false;
  private phaseTimeout: PhaseTimeout | undefined;
  private readonly held = new Set<HeldCall>();
  private readonly pauses = new Set<HeldPause>();
  private readonly active = new Map<string, ActiveStep>();
  private readonly abandonedPromises: Promise<unknown>[] = [];
  // oxlint-disable-next-line no-unused-private-class-members -- read and written through `this.report`, another StepRecorder
  private lastVerified = -1;
  // oxlint-disable-next-line no-unused-private-class-members -- read and written through `this.report`, another StepRecorder
  private completedAgents = 0;
  private readonly logged: AppLogRecord[] = [];
  readonly appLogs: AppLogStore;
  private readonly loggedCounts = { errorsAndWarnings: 0, info: 0 };
  private lastScreen: { readonly step: number; readonly screen: ScreenText } | undefined;
  private readonly earlyNavigations: { line: string; at: string }[] = [];
  private readonly maxEventsPerStep: number;
  private readonly onProgress: StepRecorderOptions['onProgress'];
  readonly projectRoot: string | undefined;
  private readonly redact: ((text: string) => string) | undefined;
  private readonly redactCut: ((text: string) => string) | undefined;
  private readonly signal: AbortSignal | undefined;
  private readonly redactThrown: boolean;
  private retainSteps: number | undefined;
  // oxlint-disable-next-line no-unused-private-class-members -- read and written through `this.report`, another StepRecorder
  private opened = 0;
  private readonly hold: RecorderHold | undefined;
  private readonly report: StepRecorder;
  private readonly actor: string | undefined;
  private cut = false;
  private readonly failed = new FailedSources();

  constructor(
    private readonly idPrefix: string,
    options: StepRecorderOptions = {},
    context?: { readonly report: StepRecorder; readonly actor: string },
  ) {
    this.report = context?.report ?? this;
    this.actor = context?.actor;
    this.maxEventsPerStep = options.maxEventsPerStep ?? 1_000;
    this.onProgress = options.onProgress;
    this.projectRoot = options.projectRoot;
    this.redact = options.redact;
    this.redactCut = options.redactCut ?? options.redact;
    this.signal = options.signal;
    this.redactThrown = options.redactThrown === true;
    this.hold = options.hold;
    this.appLogs = options.appLogs ?? new AppLogStore(
      (text) => this.redactText(text),
      (text) => this.redactCut?.(text) ?? text,
    );
  }

  timedBy(timeout: PhaseTimeout): () => void {
    this.phaseTimeout = timeout;
    return () => {
      if (this.phaseTimeout === timeout) this.phaseTimeout = undefined;
    };
  }

  forContext(actor: string, options: Pick<StepRecorderOptions, 'redact' | 'redactCut' | 'signal'>): StepRecorder {
    const { redact, redactCut = redact } = options;
    return new StepRecorder(
      this.idPrefix,
      {
        maxEventsPerStep: this.maxEventsPerStep,
        redact: (text) => this.redactText(redact?.(text) ?? text),
        redactCut: (text) => this.redactCut?.(redactCut?.(text) ?? text) ?? text,
        ...(this.onProgress === undefined ? {} : { onProgress: this.onProgress }),
        ...(this.projectRoot === undefined ? {} : { projectRoot: this.projectRoot }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
      { report: this, actor },
    );
  }

  cutOff(): void {
    this.cut = true;
    this.appLogs.close();
    for (const step of this.active.values()) {
      if (step.abandoned) continue;
      step.abandoned = true;
      step.pending?.catch(() => undefined);
      step.record.status = 'cancelled';
      this.finalizeAgentRecord(step.record, `${step.record.api} cancelled`);
      step.record.durationMs = Math.max(0, Date.now() - Date.parse(step.record.startedAt));
      this.publishEnd(step.record);
    }
  }

  sourceOf(thrown: unknown): SourceLocation | undefined {
    return this.failed.get(thrown);
  }

  redactText(text: string): string {
    return this.redact?.(text) ?? text;
  }

  async unrecorded<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (cause) {
      if (!this.redactThrown) throw cause;
      registerProviderKeys(process.env);
      throw redactedCopy(cause, this.redact ?? redactError);
    }
  }

  get busy(): boolean {
    return this.active.size > 0;
  }

  get currentStepId(): string | undefined {
    return this.current()?.id;
  }

  trackCompletion(): Readonly<TraceStep> | undefined {
    const step = this.currentStep();
    if (step === undefined) return undefined;
    step.completion ??= { index: step.record.index, firstCheck: Infinity, completionOrder: Infinity };
    return step.completion;
  }

  get completedAgentSteps(): number {
    return this.report.completedAgents;
  }

  get lastVerifiedStepIndex(): number {
    return this.report.lastVerified;
  }

  run<T>(
    kind: StepKind,
    api: string,
    rawLabel: string,
    body: () => Promise<T>,
    options: StepRunOptions = {},
  ): Promise<T> {
    const refused = this.refuseInAbortedRead();
    if (refused !== undefined) return refused;
    if (this.cut) return Promise.reject(new TestError('CANCELLED', `${api} cancelled`));
    const label = this.redact?.(rawLabel) ?? rawLabel;
    const group = this.report.enclosingGroup();
    const stack = stepStack(this.projectRoot);
    if (this.hold?.steps === true && this.holdable && this.current() === undefined && readSignal() === undefined) {
      return this.runHeld(this.hold.ask, { group, kind, api, label, stack, options, cancel: new AbortController(), promise: Promise.resolve() }, body);
    }
    return this.start(kind, api, label, stack, body, options, group);
  }

  group<T>(rawTitle: string, body: () => T | Promise<T>, options: StepGroupOptions = {}): Promise<T> {
    const refused = this.refuseInAbortedRead();
    if (refused !== undefined) return refused;
    const opened = this.open('step', TEST_STEP_API, this.redactText(rawTitle), stepStack(this.projectRoot), {}, this.enclosingGroup());
    const step: ActiveGroup = Object.assign(opened, { rethrown: new Set<unknown>(), inside: new Set<Promise<unknown>>() });
    const promise = this.executeGroup(step, body, options);
    step.pending = promise;
    this.runsInside(step.group, promise);
    return promise;
  }

  private refuseInAbortedRead(): Promise<never> | undefined {
    const reading = readSignal();
    if (reading?.aborted === true) {
      const error = abortError(reading, cancelledError);
      markAbandonedRejection(error);
      return Promise.reject(error);
    }
    registerProviderKeys(process.env);
    return undefined;
  }

  private async executeGroup<T>(step: ActiveGroup, body: () => T | Promise<T>, options: StepGroupOptions): Promise<T> {
    const { record } = step;
    const startedMs = Date.now();
    const reading = readSignal();
    const cut = this.cutAfterCallsInside(step, this.cutSignal(reading, options.signal));
    try {
      const work = this.inside({ group: step }, async () => body());
      return await (cut === undefined ? work : withAbort(work, cut.signal, () => cut.signal.reason as Error));
    } catch (thrown) {
      registerProviderKeys(process.env);
      if (step.abandoned || reading?.aborted === true) markAbandonedRejection(thrown);
      if (step.abandoned) throw thrown;
      if (options.passesThrough?.(thrown) !== true) {
        const error = classifyError(thrown);
        record.status = failedStatus(error, thrown);
        if (!step.rethrown.has(thrown)) {
          this.recordError(step, error, thrown, thrown);
        } else if (record.status !== 'cancelled') {
          const inner = step.failedInside?.get(thrown);
          if (inner !== undefined) this.carry(step, thrown, inner);
        }
      }
      step.group?.rethrown.add(thrown);
      throw thrown;
    } finally {
      cut?.release();
      this.active.delete(record.id);
      if (!step.abandoned) {
        record.durationMs = Date.now() - startedMs;
        this.publishEnd(record);
      }
    }
  }

  private cutAfterCallsInside(group: ActiveGroup, signal: AbortSignal | undefined): { readonly signal: AbortSignal; release(): void } | undefined {
    if (signal === undefined) return undefined;
    const after = new AbortController();
    const drain = async (): Promise<void> => {
      const cancelled = new TestError('CANCELLED', `${group.record.api} cancelled`);
      if (group.inside.size > 0) group.rethrown.add(cancelled);
      while (group.inside.size > 0) await Promise.allSettled(group.inside);
      after.abort(cancelled);
    };
    const cut = (): void => void drain();
    if (signal.aborted) cut();
    else signal.addEventListener('abort', cut, { once: true });
    return { signal: after.signal, release: () => signal.removeEventListener('abort', cut) };
  }

  private runsInside(group: ActiveGroup | undefined, call: Promise<unknown>): void {
    if (group === undefined) return;
    group.inside.add(call);
    const ended = (): void => void group.inside.delete(call);
    call.then(ended, ended);
  }

  async pause(): Promise<void> {
    if (this.hold === undefined) {
      return;
    }

    const request: StepHoldRequest = { kind: 'pause', number: 0, api: 'screen.pause', label: '' };
    const stack = stepStack(this.projectRoot);
    const source = sourceLocation(stack, this.projectRoot);
    const pause: HeldPause = { api: request.api, owner: this.owner, stack, cancel: new AbortController(), promise: Promise.resolve() };

    try {
      if (!this.holdable) {
        throw new TestError(
          'INVALID_ARGUMENT',
          withHint(
            `${request.api}() was called after the test body ended (in an afterEach hook, a fixture teardown, or code the test did not await)`,
            'call it in fixture setup, a beforeEach hook, or the test body, and await it',
          ),
        );
      }

      if (this.current() !== undefined || readSignal() !== undefined) {
        throw new TestError(
          'INVALID_ARGUMENT',
          withHint(
            `${request.api}() was called inside another step (an onAction hook or a project tool), an expect.poll read, or a toPass block`,
            'call it between steps in fixture setup, a beforeEach hook, or the test body',
          ),
        );
      }

      this.pauses.add(pause);
      pause.promise = this.hold.ask(source === undefined ? request : { ...request, source }, pause.cancel.signal);
      await pause.promise;
    } catch (cause) {
      if (cause instanceof Error) {
        relocateStack(cause, stack);
      }

      if (pause.cancel.signal.aborted) {
        markAbandonedRejection(cause);
      }

      throw cause;
    } finally {
      this.pauses.delete(pause);
    }
  }

  private runHeld<T>(ask: RecorderHold['ask'], call: HeldCall, body: () => Promise<T>): Promise<T> {
    const source = sourceLocation(call.stack, this.projectRoot);
    this.held.add(call);
    const number = this.steps.length + this.held.size;
    const promise = (async () => {
      try {
        await ask({ kind: 'step', number, api: call.api, label: call.label, ...(source === undefined ? {} : { source }) }, call.cancel.signal);
        call.cancel.signal.throwIfAborted();
      } catch (cause) {
        if (call.cancel.signal.aborted) markAbandonedRejection(cause);
        throw cause;
      } finally {
        this.held.delete(call);
      }
      return this.start(call.kind, call.api, call.label, call.stack, body, call.options, call.group);
    })();
    call.promise = promise;
    return promise;
  }

  private start<T>(
    kind: StepKind,
    api: string,
    label: string,
    stack: string | undefined,
    body: () => Promise<T>,
    options: StepRunOptions,
    group: ActiveGroup | undefined,
  ): Promise<T> {
    const step = this.open(kind, api, label, stack, options, group);
    const promise = this.execute(step, body, options);
    step.pending = promise;
    this.runsInside(group, promise);
    return promise;
  }

  private file(step: Pick<StepRecord, 'kind' | 'api' | 'label'> & { readonly [Key in 'source' | 'agent' | 'parent']?: StepRecord[Key] | undefined }): StepRecord {
    const index = this.report.opened;
    this.report.opened += 1;
    const record: StepRecord = {
      id: `${this.idPrefix}:${index}`,
      index,
      kind: step.kind,
      api: step.api,
      label: step.label,
      ...(this.actor === undefined ? {} : { actor: this.actor }),
      ...(step.parent === undefined ? {} : { parent: step.parent }),
      ...(step.source === undefined ? {} : { source: step.source }),
      status: 'passed',
      startedAt: timestamp(),
      durationMs: 0,
      events: [],
      ...(step.agent === undefined ? {} : { agent: step.agent }),
      ...(this.report.phase === undefined ? {} : { phase: this.report.phase }),
      artifacts: [],
    };
    this.steps.push(record);
    if (this.report !== this) this.report.steps.push(record);
    return record;
  }

  limitHistory(count = 500): void {
    this.retainSteps = count;
  }

  private open(kind: StepKind, api: string, label: string, stack: string | undefined, options: StepRunOptions, group: ActiveGroup | undefined): ActiveStep {
    const record = this.file({ kind, api, label, source: sourceLocation(stack, this.projectRoot), agent: options.agent, parent: group?.record.index });
    const step: ActiveStep = { record, group, owner: this.owner, ...(stack === undefined ? {} : { stack }) };
    this.active.set(record.id, step);
    while (this.retainSteps !== undefined && this.steps.length > this.retainSteps && !this.active.has(this.steps[0]!.id)) this.steps.shift();
    for (const { line, at } of this.earlyNavigations.splice(0)) this.fileNavigation(record, line, at);
    this.publishStart(record);
    return step;
  }

  private cutSignal(reading: AbortSignal | undefined, also?: AbortSignal): AbortSignal | undefined {
    const signals = [reading, this.signal, also].filter((signal) => signal !== undefined);
    return signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  }

  private recordError(step: ActiveStep, error: E2EError, caught: unknown, onward: unknown): void {
    const { record } = step;
    const failed = record.status !== 'cancelled';
    record.error = serializeError(error, {
      projectRoot: this.projectRoot,
      redact: this.redact,
      ...(failed ? { stepSource: step.failedInside?.get(caught), callSite: record.source } : {}),
    });
    const { source } = record.error;
    if (!failed || source === undefined) return;
    this.carry(step, onward, source);
    this.report.failed.set(onward, source);
  }

  private carry(step: ActiveStep, thrown: unknown, source: SourceLocation): void {
    for (const around of new Set([step.group, this.currentStep(), this.report.currentStep()])) {
      if (around !== undefined) (around.failedInside ??= new FailedSources()).set(thrown, source);
    }
  }

  private async execute<T>(step: ActiveStep, body: () => Promise<T>, options: StepRunOptions): Promise<T> {
    const { record } = step;
    const startedMs = Date.now();
    const reading = readSignal();
    const signal = this.cutSignal(reading);
    try {
      const result = await withAiTraceStep(record, () => {
        const work = this.inside({ record }, body);
        return signal === undefined ? work : withAbort(work, signal, () => new TestError('CANCELLED', `${record.api} cancelled`));
      });
      if (step.abandoned) return result;
      record.durationMs = Date.now() - startedMs;
      if (step.completion !== undefined) {
        step.completion.firstCheck = this.report.opened;
        this.report.completedAgents += 1;
        step.completion.completionOrder = this.report.completedAgents;
      }
      if (options.verifies === true) this.report.lastVerified = Math.max(this.report.lastVerified, record.index);
      return result;
    } catch (thrown) {
      registerProviderKeys(process.env);
      const name = step.named;
      const cause = name !== undefined && thrown === name.reason ? name.error : thrown;
      const failure = modelFailure(cause, this.redact ?? processSecrets.redact);
      if (step.abandoned) {
        const rejection = failure ?? cause;
        markAbandonedRejection(rejection);
        throw rejection;
      }
      record.durationMs = Date.now() - startedMs;
      const failed = classifyError(cause);
      const cut = failed.code !== 'CANCELLED' && this.phaseTimeout?.timeOutIfDue() === true ? cancelledError(failure ?? cause) : undefined;
      const error = cut ?? failed;
      record.status = failedStatus(error, cause);
      const needsRedaction = this.redactThrown && (failure === undefined || cut !== undefined);
      const safeFailure = needsRedaction ? redactedCopy(cut ?? cause, this.redact ?? redactError) : cut ?? failure;
      const onward = safeFailure ?? (asEngineError(cause) !== undefined ? error : cause);
      this.recordError(step, error, cause, onward);
      if (reading?.aborted === true && (error.code === 'CANCELLED' || thrown === reading.reason)) {
        markAbandonedRejection(onward);
      }
      step.group?.rethrown.add(onward);
      throw onward;
    } finally {
      this.active.delete(record.id);
      if (!step.abandoned) {
        this.finalizeAgentRecord(record, record.error?.message ?? `${record.api} ${record.status}`);
        this.settleScreen(record, step.seenScreen);
        this.publishEnd(record);
      }
    }
  }

  abandonRunning(): TestError | undefined {
    const held = [...this.held].map((call) => {
      this.held.delete(call);
      call.cancel.abort();
      const step = this.open(call.kind, call.api, call.label, call.stack, call.options, call.group);
      step.pending = call.promise;
      return step;
    });
    const pauses = [...this.pauses];
    for (const pause of pauses) {
      this.pauses.delete(pause);
      pause.cancel.abort();
      this.abandonedPromises.push(pause.promise);
    }
    const running = [...this.active.values()].filter((step) => step.abandoned === undefined);
    const count = running.length + pauses.length;
    const [pause] = pauses;
    let first: TestError | undefined;
    if (pause !== undefined) {
      const more = count > 1 ? ` and ${count - 1} more` : '';
      first = new TestError(
        'STEP_NOT_AWAITED',
        withHint(`${pause.owner} returned before ${pause.api}()${more} finished`, 'put `await` in front of screen.pause()'),
      );
      relocateStack(first, pause.stack);
    }
    for (const step of running) {
      const { record } = step;
      const more = first === undefined && count > 1 ? ` and ${count - 1} more` : '';
      const error = new TestError(
        'STEP_NOT_AWAITED',
        withHint(
          `${step.owner} returned before ${callName(record)}${more} finished`,
          record.kind === 'step' ? "put `await` in front of test.step(); a fixture can't call use() inside one" : 'put `await` in front of every step call',
        ),
      );
      relocateStack(error, step.stack);
      first ??= error;
      step.abandoned = true;
      record.status = 'failed';
      this.finalizeAgentRecord(record, error.message);
      record.durationMs = Math.max(0, Date.now() - Date.parse(record.startedAt));
      record.error = serializeError(error, { projectRoot: this.projectRoot, redact: this.redact });
      if (step.pending !== undefined) {
        step.pending.catch(() => undefined);
        this.abandonedPromises.push(step.pending);
      }
      this.publishEnd(record);
    }
    for (const { record } of held) this.active.delete(record.id);
    return first;
  }

  nameRunning(reason: Error, error: (call: string) => Error): void {
    for (const step of this.active.values()) {
      const named = error(callName(step.record));
      relocateStack(named, step.stack);
      step.named = { reason, error: named };
    }
  }

  async settleAbandoned(): Promise<void> {
    await Promise.allSettled(this.abandonedPromises);
  }

  private finalizeAgentRecord(record: StepRecord, fallbackExplanation: string): void {
    if (record.kind !== 'agent') return;
    record.metrics = record.metrics === undefined
      ? {
        modelCalls: record.events.filter((item) => item.kind === 'model').length,
        actionSteps: 0,
        observationBytes: record.visionOnly === true
          ? 0
          : record.events.reduce(
            (max, item) => (item.kind === 'observation' && item.bytes !== undefined ? Math.max(max, item.bytes) : max),
            0,
          ),
        contextBytes: 0,
        ledgerBytes: 0,
      }
      : { ...record.metrics };
    if (record.api === 'agent.assert' && record.metrics.modelCalls >= 1) {
      record.observationRevision ??= 'abandoned';
      record.explanation ??= this.redact?.(fallbackExplanation) ?? fallbackExplanation;
    }
  }

  private publishEnd(record: StepRecord): void {
    this.onProgress?.({
      phase: 'end',
      kind: record.kind,
      api: record.api,
      label: record.label,
      status: record.status,
      durationMs: record.durationMs,
      modelCalls: record.events.filter((event) => event.kind === 'model').length,
      ...(record.cache === undefined ? {} : { cache: { mode: record.cache.mode, ...(record.cache.reason === undefined ? {} : { reason: record.cache.reason }) } }),
      ...(record.error === undefined ? {} : { error: record.error }),
      ...(record.explanation === undefined ? {} : { explanation: record.explanation }),
    }, record);
  }

  attachArtifact(artifactId: string): void {
    this.captureAttachment().attach(artifactId);
  }

  captureAttachment(): { readonly stepId: string | undefined; readonly attach: (artifactId: string) => void } {
    const target = this.scope()?.record === undefined ? this.lastOwn() : this.current();
    return {
      stepId: target?.id,
      attach: (artifactId: string): void => {
        if (target !== undefined) target.artifacts.push(artifactId);
      },
    };
  }

  recordEvent(event: StepEvent): void {
    const current = this.current();
    if (current === undefined) return;
    this.push(current, event);
  }

  recordAppEvent(event: AppEvent, at: string = timestamp()): void {
    const target = this.current() ?? this.lastOwn();
    if (event.kind === 'navigation') {
      if (target === undefined) {
        if (this.earlyNavigations.length < this.maxEventsPerStep) this.earlyNavigations.push({ line: event.line, at });
      }
      else {this.fileNavigation(target, event.line, at);}
      return;
    }
    const { entry } = event;
    this.appLogs.push(entry, at);
    if (entry.level === 'debug') return;
    const counted = entry.level === 'info' ? 'info' : 'errorsAndWarnings';
    if (this.loggedCounts[counted] >= APP_LOG_LIMITS[counted]) return;
    this.loggedCounts[counted] += 1;
    const { location } = entry;
    const line = entry.text.replace(/\s+/g, ' ').trim();
    const raw =
      entry.source === 'console' && location !== undefined && location.url !== ''
        ? `${line} (at ${location.url}${location.line === undefined ? '' : `:${location.line}`})`
        : line;
    registerProviderKeys(process.env);
    const text = bound(this.redactText(raw), KEPT_APP_LOG_CHARS);
    this.logged.push({ source: entry.source, level: entry.level, text, at, ...(target === undefined ? {} : { step: target.index }) });
  }

  appLog(): readonly AppLogRecord[] {
    registerProviderKeys(process.env);
    return this.logged.map((record) => ({ ...record, text: bound(this.redactText(record.text), MAX_EVENT_DETAIL_CHARS) }));
  }

  recordScreen(read: () => ScreenText | undefined): void {
    const step = this.currentStep();
    if (step !== undefined) step.seenScreen = read;
  }

  private settleScreen(record: StepRecord, read: (() => ScreenText | undefined) | undefined): void {
    if (read === undefined) return;
    let screen: ScreenText | undefined;
    try {
      screen = read();
    } catch {
      return;
    }
    if (screen === undefined) return;
    record.screen = compareScreens(this.lastScreen, screen);
    this.lastScreen = { step: record.index, screen };
  }

  private fileNavigation(target: StepRecord, line: string, at: string): void {
    this.push(target, { kind: 'navigation', startedAt: at, durationMs: 0, status: 'passed', detail: line.replace(/\s+/g, ' ').trim() });
  }

  private push(step: StepRecord, event: StepEvent): void {
    if (step.events.length >= this.maxEventsPerStep) return;
    const detail = event.detail === undefined ? undefined : (this.redact?.(event.detail) ?? event.detail);
    const told = detail === undefined ? event : { ...event, detail: bound(detail, MAX_EVENT_DETAIL_CHARS) };
    const redacted = told.reasoning === undefined ? told : { ...told, reasoning: this.forReport(told.reasoning) };
    step.events.push(redacted);
    this.onProgress?.({ phase: 'event', api: step.api, event: redacted }, step);
  }

  replaying(active: boolean): void {
    const current = this.current();
    if (current === undefined) return;
    this.onProgress?.({ phase: 'replay', api: current.api, active }, current);
  }

  activity(activity: StepActivity): void {
    const current = this.current();
    if (current === undefined) return;
    this.onProgress?.({ phase: 'activity', api: current.api, activity }, current);
  }

  attachAgentDetails(details: StepAgentDetails): void {
    const current = this.current();
    if (current === undefined) return;
    if (details.metrics !== undefined) current.metrics = details.metrics;
    if (details.model !== undefined) current.model = { ...details.model, provider: processSecrets.redact(details.model.provider), model: processSecrets.redact(details.model.model) };
    if (details.cache !== undefined) current.cache = this.cacheForReport(details.cache);
    if (details.observationRevision !== undefined) {
      current.observationRevision = details.observationRevision;
    }
    if (details.observationTruncated !== undefined) {
      current.observationTruncated = details.observationTruncated;
    }
    if (details.explanation !== undefined) {
      current.explanation = this.redact?.(details.explanation) ?? details.explanation;
    }
    if (details.visionInput !== undefined) current.visionInput = details.visionInput;
    if (details.visionDegraded !== undefined) current.visionDegraded = details.visionDegraded;
    if (details.visionOnly !== undefined) current.visionOnly = details.visionOnly;
    if (details.turns !== undefined) {
      current.turns = details.turns.map((turn) => ({ ...turn, calls: turn.calls.map((call) => this.forReport(call)), outcome: this.forReport(turn.outcome) }));
    }
  }

  private forReport(text: string): string {
    return this.report === this ? text : this.report.redactText(text);
  }

  attachViewport(viewport: { width: number; height: number; scale: number }): void {
    const current = this.current();
    if (current !== undefined) current.viewport = viewport;
  }

  all(): readonly StepRecord[] {
    return this.report.steps;
  }

  completed(): readonly StepRecord[] {
    return this.steps.filter((step) => step.actor === this.actor && !this.active.has(step.id));
  }

  private cacheForReport(told: StepCacheRecord): StepCacheRecord {
    const cache = told.detail === undefined ? told : { ...told, detail: this.forReport(told.detail) };
    if (cache.recordedBy === undefined) return cache;
    const { recordedBy, ...rest } = cache;
    const redact = this.redact ?? processSecrets.redact;
    const model = readRecordedModel({ provider: redact(recordedBy.provider), model: redact(recordedBy.model) }, MAX_TRACE_DESCRIPTOR_CHARS);
    return model === undefined ? rest : { ...rest, recordedBy: model };
  }

  private lastOwn(): StepRecord | undefined {
    return this.steps.findLast((step) => step.actor === this.actor && step.kind !== 'step');
  }

  private scope(): StepScope | undefined {
    return scopes.getStore()?.get(this.scopeKey);
  }

  private inside<T>(scope: StepScope, body: () => T): T {
    return scopes.run(new Map(scopes.getStore()).set(this.scopeKey, { ...this.scope(), ...scope }), body);
  }

  private currentStep(): ActiveStep | undefined {
    const record = this.scope()?.record;
    const step = record === undefined ? undefined : this.active.get(record.id);
    return step?.abandoned === undefined ? step : undefined;
  }

  private current(): StepRecord | undefined {
    return this.currentStep()?.record;
  }

  private enclosingGroup(): ActiveGroup | undefined {
    for (let group = this.scope()?.group; group !== undefined; group = group.group) {
      if (this.active.has(group.record.id) && group.abandoned === undefined) return group;
    }
    return undefined;
  }

  private publishStart(record: StepRecord): void {
    const { kind, api, label, source } = record;
    this.onProgress?.({ phase: 'start', kind, api, label, ...(source === undefined ? {} : { source }) }, record);
  }
}

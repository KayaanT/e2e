import { asEngineError, E2EError, errorMessage, isE2EError, TestError } from './errors.ts';

export class Deadline {
  readonly endsAt: number;

  constructor(timeoutMs: number, now: number = Date.now()) {
    this.endsAt = now + timeoutMs;
  }

  /** Remaining budget in ms, never negative. */
  remaining(now: number = Date.now()): number {
    return Math.max(0, this.endsAt - now);
  }

  expired(now: number = Date.now()): boolean {
    return now >= this.endsAt;
  }

  /** Returns a deadline capped by another deadline. */
  static min(a: Deadline, b: Deadline): Deadline {
    return a.endsAt <= b.endsAt ? a : b;
  }
}

export class StepDeadline extends Deadline {
  readonly startedAt: number;

  constructor(timeoutMs: number, cap: Deadline, now: number = Date.now()) {
    super(Math.min(timeoutMs, cap.endsAt - now), now);
    this.startedAt = now;
  }

  elapsed(now: number = Date.now()): number {
    return now - this.startedAt;
  }
}

export function checkStepTimeout(timeout: unknown, api: string): asserts timeout is number | undefined {
  if (timeout === undefined || (typeof timeout === 'number' && Number.isFinite(timeout) && timeout >= 0)) return;
  throw new TestError('INVALID_ARGUMENT', `${api} timeout must be a finite number of milliseconds, 0 or more; got ${errorMessage(timeout)}`);
}

export function stepTimeout(timeout: unknown, api: string): number | undefined {
  checkStepTimeout(timeout, api);
  return timeout === 0 ? Number.POSITIVE_INFINITY : timeout;
}

export function abortError(signal: AbortSignal, fallback: () => Error): Error {
  return isE2EError(signal.reason) ? signal.reason : fallback();
}

export function cancelledError(cause?: unknown): E2EError {
  return new E2EError('infrastructure', 'CANCELLED', 'operation cancelled', cause === undefined ? {} : { cause });
}

/** Sleeps for ms, rejecting early if the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal, cancelledError));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(signal === undefined ? cancelledError() : abortError(signal, cancelledError));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export const MAX_TIMER_MS = 2 ** 31 - 1;

export function budgetText(ms: number): string {
  if (ms > 0 && ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms > 0 && ms % 1000 === 0) return `${ms / 1000}s`;
  return `${ms}ms`;
}

export const POLL_INTERVAL_MS = 100;

const EARLY_READS_MS: readonly number[] = [20, 50];

const MIN_POLL_GAP_MS = 10;

export function pollDelay(elapsedMs: number): number {
  const earliest = elapsedMs + MIN_POLL_GAP_MS;
  const next = EARLY_READS_MS.find((at) => at >= earliest) ?? Math.ceil(earliest / POLL_INTERVAL_MS) * POLL_INTERVAL_MS;
  return Math.min(next - elapsedMs, POLL_INTERVAL_MS);
}

export class ReadWindow {
  readonly deadline: Deadline;
  private readonly cap: Deadline;
  private slowestMs = 0;
  private lastStartedWithMs = Number.POSITIVE_INFINITY;

  constructor(deadline: Deadline, cap: Deadline = deadline) {
    this.deadline = deadline;
    this.cap = cap;
  }

  timeoutMs(): number {
    const now = Date.now();
    return Math.max(1, Math.min(this.cap.remaining(now), this.deadline.endsAt + this.slowestMs - now));
  }

  starting(now: number = Date.now()): void {
    this.lastStartedWithMs = this.deadline.remaining(now);
  }

  async read<T>(call: (timeoutMs: number) => Promise<T>): Promise<T> {
    const startedAt = Date.now();
    this.starting(startedAt);
    let answered = true;
    try {
      return await call(this.timeoutMs());
    } catch (cause) {
      answered = !isOperationTimeout(cause);
      throw cause;
    } finally {
      if (answered) this.slowestMs = Math.max(this.slowestMs, Date.now() - startedAt);
    }
  }

  confirming(minMs: number): ReadWindow {
    return new ReadWindow(new Deadline(Math.max(minMs, this.slowestMs, this.deadline.remaining())), this.cap);
  }

  cutOff(cause: unknown): boolean {
    return this.lastStartedWithMs < Math.max(POLL_INTERVAL_MS, this.slowestMs) && isOperationTimeout(cause);
  }
}

export function isOperationTimeout(cause: unknown): boolean {
  const engineError = asEngineError(cause) ?? asEngineError(cause instanceof Error ? cause.cause : undefined);
  return engineError?.code === 'OPERATION_TIMEOUT';
}

export function isInputBudgetTimeout(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  const failure = asEngineError(cause) === undefined ? cause.cause : cause;
  if (!(failure instanceof Error)) return false;
  const code = asEngineError(failure)?.code;
  return (code === 'OPERATION_TIMEOUT' || code === 'ACTION_MAY_HAVE_COMMITTED') && asEngineError(failure.cause)?.code === 'OPERATION_TIMEOUT';
}

export interface PollConditionOptions {
  readonly deadline: Deadline;
  readonly signal: AbortSignal;
  readonly negated: boolean;
  /**
   * Evaluates the positive condition once, every read bounded by
   * `deadline`: a read on a longer budget outlasts the poll. Returns
   * undefined when the condition cannot be evaluated yet: the poll keeps
   * waiting, negated or not.
   */
  evaluate(): Promise<boolean | undefined>;
  /** Builds the poll's failure; `cause` is the read the deadline cut off, when one did. */
  onTimeout(cause?: unknown): Error | Promise<Error>;
}

export interface PollReadsOptions extends Omit<PollConditionOptions, 'evaluate'> {
  readonly reads: ReadWindow;
  evaluate(reads: ReadWindow): Promise<boolean | undefined>;
}

/**
 * Polls a condition until a read sees it hold (or, when negated, until a read
 * sees it not hold), throwing the caller's error at the deadline. No sleep
 * runs past the deadline, so the last read starts at it and never sees a
 * state that arrived later.
 *
 * A read the deadline cut off (an `OPERATION_TIMEOUT` on a read that started
 * with under one poll tick left) after an earlier one completed saw nothing:
 * the poll ends there with the caller's error. So does a poll whose signal
 * aborts with an `OPERATION_TIMEOUT` (its call's budget ran out) after a
 * read completed.
 */
export function pollCondition(options: PollConditionOptions): Promise<void> {
  return pollReads({ ...options, reads: new ReadWindow(options.deadline) });
}

export async function pollReads(options: PollReadsOptions): Promise<void> {
  const { deadline, negated, reads } = options;
  const startedAt = Date.now();
  let sampled = false;
  for (;;) {
    let value: boolean | undefined;
    reads.starting();
    try {
      value = await options.evaluate(reads);
      sampled = true;
    } catch (cause) {
      if (!sampled || !(reads.cutOff(cause) || budgetRanOut(options.signal))) throw cause;
      throw await options.onTimeout(cause);
    }
    if (value === !negated) return;
    const now = Date.now();
    if (deadline.expired(now)) throw await options.onTimeout();
    try {
      await sleep(Math.min(pollDelay(now - startedAt), deadline.remaining(now)), options.signal);
    } catch (cause) {
      if (!budgetRanOut(options.signal)) throw cause;
      throw await options.onTimeout();
    }
  }
}

function budgetRanOut(signal: AbortSignal): boolean {
  return signal.aborted && isOperationTimeout(signal.reason);
}

/**
 * Races a promise against a timeout; on timeout invokes onTimeout to build the
 * error. An infinite timeout, `stepTimeout`'s 0, sets no timer; one longer
 * than `MAX_TIMER_MS` runs as a chain of timers, since one would fire at once.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => Error,
): Promise<T> {
  if (timeoutMs === Number.POSITIVE_INFINITY) return promise;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        const arm = (leftMs: number): void => {
          timer = setTimeout(() => (leftMs > MAX_TIMER_MS ? arm(leftMs - MAX_TIMER_MS) : reject(onTimeout())), Math.min(leftMs, MAX_TIMER_MS));
        };
        arm(timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const NEVER_ABORTS = new AbortController().signal;

export async function withScopedBudget<T>(
  timeoutMs: number,
  parent: AbortSignal,
  onTimeout: () => Error,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const scope = new AbortController();
  try {
    return await withTimeout(
      Promise.resolve().then(() => run(AbortSignal.any([parent, scope.signal]))),
      timeoutMs,
      onTimeout,
    );
  } catch (cause) {
    scope.abort();
    throw cause;
  }
}

export async function withAbort<T>(
  work: Promise<T> | (() => Promise<T>),
  signal: AbortSignal,
  fallback: () => Error,
): Promise<T> {
  if (signal.aborted) {
    if (typeof work !== 'function') void work.catch(() => undefined);
    throw abortError(signal, fallback);
  }
  const promise = typeof work === 'function' ? work() : work;
  if (signal.aborted) {
    void promise.catch(() => undefined);
    throw abortError(signal, fallback);
  }
  let listener: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        listener = () => reject(abortError(signal, fallback));
        signal.addEventListener('abort', listener, { once: true });
      }),
    ]);
  } finally {
    if (listener !== undefined) signal.removeEventListener('abort', listener);
  }
}

export async function waitAtMost(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  const stopped = new Error('stopped waiting');
  await withTimeout(promise, timeoutMs, () => stopped).catch((cause: unknown) => {
    if (cause !== stopped) throw cause;
  });
}

/** Best-effort cleanup: abandon the wait at cancellation or timeout, absorbing late failures. */
export function withinCleanupBudget(
  promise: Promise<unknown>,
  budget: { readonly signal: AbortSignal; readonly timeoutMs: number },
): Promise<void> {
  return new Promise<void>((resolve) => {
    const settle = (): void => {
      clearTimeout(timer);
      budget.signal.removeEventListener('abort', settle);
      resolve();
    };
    const timer = setTimeout(settle, Math.max(0, budget.timeoutMs));
    budget.signal.addEventListener('abort', settle, { once: true });
    promise.then(settle, settle);
    if (budget.signal.aborted) settle();
  });
}

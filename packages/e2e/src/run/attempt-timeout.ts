import { Deadline } from '@e2e-dev/core/lib/internal/time';
import type { AttemptBudget } from '@e2e-dev/core/lib/run/budget';
import { leftRunning } from '@e2e-dev/core/lib/run/operation-scope';
import type { StepRecorder } from '@e2e-dev/core/lib/run/steps';
import { isRuntimeSkip } from '../internal/skip.ts';

const TIMER_EARLY_MS = 1;

export class AttemptTimeout {
  private current: number;
  private stoppedMs: number | undefined;
  private timer: { stop(): void; check(): void; timeOut(): void } | undefined;
  private ended = false;

  constructor(
    readonly budget: AttemptBudget,
    timeoutMs: number,
    private readonly steps: Pick<StepRecorder, 'timedBy'> | undefined,
    private readonly onMoved?: (remainingMs: number) => void,
  ) {
    this.current = timeoutMs;
  }

  get timeoutMs(): number {
    return this.current;
  }

  private expireIfDue(): boolean {
    if (this.timer === undefined || this.stoppedMs !== undefined || !this.budget.clock.expired()) return false;
    this.timer.timeOut();
    return true;
  }

  checkSetup(): void {
    if (this.ended || this.expireIfDue()) this.budget.signal.throwIfAborted();
  }

  set(timeoutMs: number): boolean {
    if (this.ended || this.expireIfDue()) return false;
    const deltaMs = timeoutMs - this.current;
    this.current = timeoutMs;
    if (this.stoppedMs !== undefined) {
      this.stoppedMs = Math.max(0, this.stoppedMs + deltaMs);
      return true;
    }
    this.budget.clock = new Deadline(deltaMs, this.budget.clock.endsAt);
    this.onMoved?.(this.budget.clock.remaining());
    this.timer?.check();
    return true;
  }

  stop(): boolean {
    const remainingMs = this.budget.clock.remaining();
    if (remainingMs === 0 && this.timer !== undefined) {
      this.timer.check();
      return false;
    }
    this.timer?.stop();
    this.stoppedMs = remainingMs;
    return true;
  }

  refill(): void {
    if (this.stoppedMs !== undefined) this.budget.clock = new Deadline(this.stoppedMs);
  }

  start(): void {
    if (this.stoppedMs === undefined) return;
    const remainingMs = this.stoppedMs;
    this.budget.clock = new Deadline(remainingMs);
    this.stoppedMs = undefined;
    this.timer?.check();
    this.onMoved?.(remainingMs);
  }

  race<T>(work: Promise<T>, onTimeout: () => Error): Promise<T> {
    let handle: ReturnType<typeof setTimeout> | undefined;
    let fail: (error: Error) => void = () => undefined;
    let timedOut = false;
    let workSettled = false;
    const stop = (): void => {
      clearTimeout(handle);
      handle = undefined;
    };
    const timeOut = (): void => {
      if (timedOut || workSettled) return;
      timedOut = true;
      stop();
      fail(onTimeout());
    };
    const check = (): void => {
      stop();
      if (this.stoppedMs !== undefined) return;
      const remaining = this.budget.clock.remaining();
      if (remaining > 0) handle = setTimeout(check, remaining);
      else timeOut();
    };
    const timeOutIfDue = (): boolean => {
      if (workSettled) return false;
      if (leftRunning()) return false;
      if (this.stoppedMs !== undefined) return false;
      if (this.budget.clock.remaining() > TIMER_EARLY_MS) return false;
      timeOut();
      return true;
    };
    const timer = { stop, check, timeOut };
    const untimed = this.steps?.timedBy({ timeOutIfDue });
    const settled = new Promise<T>((resolve, reject) => {
      fail = reject;
      work.then(
        (value) => {
          if (this.expireIfDue()) return;
          workSettled = true;
          resolve(value);
        },
        (cause: unknown) => {
          if (isRuntimeSkip(cause) && this.expireIfDue()) return;
          workSettled = true;
          reject(cause);
        },
      );
    });
    const end = (): void => {
      stop();
      untimed?.();
      this.ended = true;
      if (this.timer === timer) this.timer = undefined;
    };
    settled.then(end, end);
    this.timer = timer;
    check();
    return settled;
  }
}

import { Deadline, EngineError, isTimeoutReason, type EngineCall } from '@e2e-dev/core/engine';
import { DriverFailure } from './driver.ts';
import { LAUNCH_POLL_MS, sleep } from './launch-ownership.ts';
import { describeLastRead, handOffClause, type WindowsRead } from './launch-report.ts';
import type { ProjectedScreen } from './nodes.ts';
import { lockedScreen } from './windows.ts';

export const LAUNCH_READY_MS = 10_000;

export const QUIT = new Error('the app quit');
export const STATUS_ITEMS_UNREAD = new Error('the status items could not be read');

export interface LaunchedApp {
  readonly app: string;
  readonly foreground: boolean;
  readonly attached: boolean;
  readonly runningBefore: readonly number[];
  read(timeoutMs: number): Promise<WindowsRead>;
  readable(read: WindowsRead): ProjectedScreen | undefined;
  inDock(): boolean;
  exited(): Promise<boolean>;
  screenLocked(): boolean | null;
}

export async function windowReadable(operation: EngineCall, launched: LaunchedApp): Promise<void> {
  const { app } = launched;
  const opened = launched.attached ? 'runs' : 'launched';
  const operationMs = operation.timeoutMs;
  const budgetBound = operationMs < LAUNCH_READY_MS;
  const startedAt = Date.now();
  const deadline = new Deadline(Math.min(operationMs, LAUNCH_READY_MS), startedAt);
  const reads = new ReadWindow(deadline, new Deadline(operationMs, startedAt));
  let sawWindow = false;
  let sawStatusItems = false;
  let listedNone = false;
  let itemsUnread = false;
  let timedOut = false;
  let cutOff = false;
  let last: WindowsRead | DriverFailure | undefined;
  while (!deadline.expired()) {
    if (operation.signal.aborted && !isTimeoutReason(operation.signal.reason)) throw new EngineError('CANCELLED', `opening ${app} was cancelled`, { retryable: false });
    if (operation.signal.aborted) break;
    let screen: ProjectedScreen | undefined;
    let current: WindowsRead | undefined;
    let noWindow = false;
    try {
      current = await reads.read((timeoutMs) => launched.read(timeoutMs));
      last = current;
      screen = launched.readable(current);
      noWindow = screen?.windowId === undefined;
    } catch (cause) {
      const answered = cause instanceof EngineError && cause.cause instanceof DriverFailure ? cause.cause : undefined;
      if (current === undefined && answered !== undefined) last = answered;
      if (cause instanceof EngineError && cause.code === 'OPERATION_TIMEOUT') {
        const waitEnded = current === undefined && answered === undefined && last !== undefined && reads.cutOff();
        timedOut = !waitEnded;
        cutOff = current === undefined && answered === undefined && !waitEnded;
        break;
      }
      const stale = cause instanceof EngineError && cause.code === 'NODE_STALE' && cause.retryable;
      if (!(cause instanceof EngineError && (stale || cause.cause === QUIT))) throw cause;
      if (cause.cause === STATUS_ITEMS_UNREAD) itemsUnread = true;
      else if (stale) sawWindow = true;
    }
    if (current !== undefined) itemsUnread = false;
    if (screen !== undefined && screen.windowId === undefined) {
      if (!launched.inDock() && screen.cutShort) itemsUnread = true;
      else if (!launched.inDock()) return;
      else sawStatusItems = listedNone = true;
    } else if (screen !== undefined) {
      if (!screen.rootUnread) return;
      sawWindow = true;
    } else if (current !== undefined) {listedNone = true;}
    if (await launched.exited()) {
      const quit = launched.attached ? `${app} quit while the session attached to it` : `${app} quit right after it launched, before it showed a window${handOffClause(': ', launched.runningBefore)}`;
      throw new EngineError('ENGINE_FAILURE', quit, { retryable: false });
    }
    if (launched.attached && noWindow) return;
    await sleep(Math.min(LAUNCH_POLL_MS, deadline.remaining()), operation.signal);
  }
  if (budgetBound || operation.signal.aborted) throw new EngineError('OPERATION_TIMEOUT', `${app} ${opened}, but the open ran out of time before its window could be read`, { retryable: false });
  if (launched.screenLocked() === true) throw lockedScreen(app);
  if (!sawWindow && itemsUnread && !sawStatusItems) {
    throw new EngineError('ENGINE_FAILURE', `${app} ${opened} and listed no window, and did not answer for its status items in the menu bar within ${LAUNCH_READY_MS / 1000} s`, { retryable: false });
  }
  if (!sawWindow && listedNone) throw new EngineError('ENGINE_FAILURE', openedNoWindow(app, { statusItems: sawStatusItems, inDock: launched.inDock(), foreground: launched.foreground }), { retryable: false });
  throw new EngineError('ENGINE_FAILURE', `${app} ${opened}, but its window cannot be read through accessibility${timedOut ? ' (a read ran out of time)' : ''}: ${describeLastRead(last, cutOff)}. The window may be off screen`, {
    retryable: false,
  });
}

function openedNoWindow(app: string, saw: { readonly statusItems: boolean; readonly inDock: boolean; readonly foreground: boolean }): string {
  const within = `within ${LAUNCH_READY_MS / 1000} s`;
  if (!saw.inDock) return `${app} launched, but showed no window and no status item in the menu bar ${within}`;
  const forward = 'Some apps, such as document-based ones, show a window only once they come forward; run with --headed for them, or set desktop({ physicalInput: true })';
  if (saw.statusItems) {
    return `${app} launched and shows a status item in the menu bar, but opened no window ${within}. An app with a Dock icon is open once its window can be read; one with none (LSUIElement, or the accessory activation policy) is open on its status item alone${saw.foreground ? '' : `. ${forward}`}`;
  }
  if (!saw.foreground) return `${app} launched in the background and opened no window. ${forward}`;
  return `${app} launched, but listed no window ${within}: it may open none or take longer to show its first window`;
}

class ReadWindow {
  private readonly deadline: Deadline;
  private readonly cap: Deadline;
  private slowestMs = 0;
  private lastStartedWithMs = Number.POSITIVE_INFINITY;

  constructor(deadline: Deadline, cap: Deadline) {
    this.deadline = deadline;
    this.cap = cap;
  }

  async read<T>(call: (timeoutMs: number) => Promise<T>): Promise<T> {
    const startedAt = Date.now();
    this.lastStartedWithMs = this.deadline.remaining(startedAt);
    const timeoutMs = Math.max(1, Math.min(this.cap.remaining(startedAt), this.deadline.endsAt + this.slowestMs - startedAt));
    const value = await call(timeoutMs);
    this.slowestMs = Math.max(this.slowestMs, Date.now() - startedAt);
    return value;
  }

  cutOff(): boolean {
    return this.lastStartedWithMs < Math.max(LAUNCH_POLL_MS, this.slowestMs);
  }
}

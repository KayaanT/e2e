import { EngineError, FIRST_SCREEN, TestError } from '@e2e-dev/core/engine';
import type { RawWindow } from './driver.ts';
import type { ProjectedScreen } from './nodes.ts';

export function byPreference(windows: readonly RawWindow[]): RawWindow[] {
  const rank = (window: RawWindow): number => {
    if (window.is_focused === true) return 0;
    if (window.is_main === true) return 1;
    return window.visible !== false ? 2 : 3;
  };
  return windows.filter((window) => window.system !== true).toSorted((a, b) => rank(a) - rank(b));
}

function isReadable(window: RawWindow): boolean {
  return window.system !== true && window.accessible !== false;
}

export interface PointWindow {
  readonly id: string;
  readonly sheet: string | undefined;
}

export function pointIn(screen: ProjectedScreen): PointWindow | undefined {
  return screen.windowId === undefined ? undefined : { id: screen.windowId, sheet: screen.sheet };
}

export type CallWindow = { readonly kind: 'active' } | { readonly kind: 'window'; readonly id: string } | { readonly kind: 'pendingFirst' };

export class PointWindows {
  private active: PointWindow | undefined;
  private readonly named = new Map<string, string | undefined>();

  taken(call: CallWindow, point: PointWindow | undefined): void {
    if (call.kind === 'active') this.active = point;
    else if (point !== undefined) this.named.set(point.id, point.sheet);
  }

  observed(call: CallWindow): PointWindow | undefined {
    switch (call.kind) {
      case 'active':
        return this.active;
      case 'window':
        return this.named.has(call.id) ? { id: call.id, sheet: this.named.get(call.id) } : undefined;
      case 'pendingFirst':
        return undefined;
    }
  }

  forgetActive(): void {
    this.active = undefined;
  }

  keep(open: ReadonlySet<string>): void {
    for (const id of this.named.keys()) if (!open.has(id)) this.named.delete(id);
  }

  clear(): void {
    this.active = undefined;
    this.named.clear();
  }
}

export const UNKNOWN_SHEET = '?';

export function sheetKey(window: RawWindow): string | undefined {
  if (window.sheet_focused !== true) return undefined;
  return window.sheet_id ?? UNKNOWN_SHEET;
}

export function sheetChange(before: string | undefined, now: string | undefined): string | undefined {
  if (before === now && before !== UNKNOWN_SHEET) return undefined;
  if (before === undefined) return 'a sheet opened over the window';
  if (now === undefined) return 'the sheet the point was taken on closed';
  return 'another sheet took the place of the one the point was taken on';
}

export const UNREADABLE = new Error('no window of the app could be read');

export function lockedScreen(appName: string | undefined): EngineError {
  return new EngineError('ENGINE_FAILURE', `the screen is locked, so no window of ${appName ?? 'the app'} can be read through accessibility; unlock it and run again`, { retryable: false });
}

export interface ScreenLock {
  locked(): boolean;
  appName(): string | undefined;
}

export type WindowListing = 'lenient' | 'appMustRun' | 'whileRunning';

export function closedWindow(screen: string): TestError {
  return new TestError('ACTION_FAILED', `${screen === FIRST_SCREEN ? 'the first screen, the one `screen` stays on,' : 'the screen'} has closed; context.screens() lists the open ones`);
}

export class OpenWindows {
  private first: string | undefined;
  private missingFirst: string | undefined;
  private readonly ranks = new Map<string, number>();
  private rank = 0;

  constructor(private readonly lock: ScreenLock) {}

  reset(): void {
    this.first = undefined;
    this.missingFirst = undefined;
    this.ranks.clear();
  }

  launched(id: string): void {
    this.first = id;
    this.missingFirst = undefined;
  }

  see(windows: readonly RawWindow[]): void {
    if (windows.every((window) => window.system === true)) {
      if ((this.first !== undefined || this.ranks.size > 0) && !this.lock.locked()) this.reset();
      return;
    }
    const open = new Set(windows.map((window) => window.id));
    for (const id of this.ranks.keys()) if (!open.has(id)) this.ranks.delete(id);
    const fresh = windows.filter((window) => !this.ranks.has(window.id)).toSorted((a, b) => Number(a.id) - Number(b.id) || 0);
    for (const window of fresh) this.ranks.set(window.id, (this.rank += 1));
    if (this.first !== undefined && !open.has(this.first)) {
      this.missingFirst = this.first;
      this.first = undefined;
    }
    if (this.missingFirst !== undefined) {
      if (open.has(this.missingFirst) && windows.some((window) => window.id === this.missingFirst && isReadable(window))) {
        this.first = this.missingFirst;
        this.missingFirst = undefined;
      } else if (!windows.some(isReadable) && !this.lock.locked()) {
        this.missingFirst = undefined;
      }
      return;
    }
    this.first ??= byPreference(windows).find(isReadable)?.id;
  }

  get firstId(): string | undefined {
    return this.first;
  }

  resolve(screen: string | undefined, windows: readonly RawWindow[]): CallWindow {
    if (screen === undefined) return { kind: 'active' };
    if (screen === FIRST_SCREEN && this.first === undefined) {
      if (this.missingFirst !== undefined) throw closedWindow(screen);
      return { kind: 'pendingFirst' };
    }
    const id = screen === FIRST_SCREEN ? this.first : screen;
    if (id !== undefined && windows.some((window) => window.id === id)) return { kind: 'window', id };
    if (this.lock.locked()) throw lockedScreen(this.lock.appName());
    throw closedWindow(screen);
  }

  inOrder(windows: readonly RawWindow[]): RawWindow[] {
    const rank = (window: RawWindow): number => (window.id === this.first ? 0 : (this.ranks.get(window.id) ?? Number.MAX_SAFE_INTEGER));
    return windows.filter(isReadable).toSorted((a, b) => rank(a) - rank(b));
  }
}

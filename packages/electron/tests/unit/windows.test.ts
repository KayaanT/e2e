import { EventEmitter } from 'node:events';
import { FIRST_SCREEN, stepTimeout, TestError, withTimeout, type EngineFixtureContext, type FixtureOperation, type OperationContext } from '@e2e-dev/core/engine';
import { describe, expect, it, vi } from 'vitest';
import { createElectronFixture } from '../../src/electron.ts';
import type { PageTarget } from '../../src/page.ts';
import { inDocument } from '../../src/locate.ts';
import type { WindowMatcher } from '../../src/fixtures.ts';
import type { ElectronSurface } from '../../src/surface.ts';
import { closedScreen, nodeId, screenId, Windows, type AppWindow } from '../../src/windows.ts';

/** The part of a page target the registry reads: its URL, whether it closed, and its close event. */
class FakePage extends EventEmitter {
  private closed = false;
  readonly address: string;
  generation = 0;
  /** What the document says its title is: a busy renderer never answers. */
  titleAnswer: Promise<string> = Promise.resolve('');

  constructor(address = 'file:///app/index.html') {
    super();
    this.address = address;
  }

  url(): string {
    return this.address;
  }

  title(): Promise<string> {
    return this.titleAnswer;
  }

  isClosed(): boolean {
    return this.closed;
  }

  close(): void {
    this.closed = true;
    this.emit('close');
  }
}

function open(windows: Windows, address?: string): { readonly page: FakePage; readonly serial: number } {
  const page = new FakePage(address);
  const window = windows.add(page as unknown as PageTarget);
  if (window === undefined) throw new Error('the page was not registered');
  return { page, serial: window.serial };
}

describe('Windows', () => {
  it('lists no window that closed while the titles were read, and says which is first after the wait', async () => {
    const windows = new Windows();
    const main = open(windows);
    const popup = open(windows);
    const listing = windows.screens(async (window) => {
      // The popup closes while the main window's renderer is still answering.
      if (window.serial === main.serial) popup.page.close();
      return `window ${window.serial}`;
    });
    expect(await listing).toEqual([{ id: String(main.serial), title: `window ${main.serial}`, location: 'file:///app/index.html', active: true, first: true }]);

    const next = open(windows);
    const closing = windows.screens(async (window) => {
      if (window.serial === next.serial) main.page.close();
      return '';
    });
    expect((await closing).map(({ id, active, first }) => [id, active, first])).toEqual([[String(next.serial), true, false]]);
  });

  it('shows the first window the app opened, and one a later window does not take over', () => {
    const windows = new Windows();
    const first = open(windows);
    open(windows);
    expect(windows.current()?.serial).toBe(first.serial);
    expect(windows.open()).toHaveLength(2);
  });

  it('registers a page once, and never a closed one', () => {
    const windows = new Windows();
    const { page } = open(windows);
    expect(windows.add(page as unknown as PageTarget)).toBeUndefined();
    const closed = new FakePage();
    closed.close();
    expect(windows.add(closed as unknown as PageTarget)).toBeUndefined();
  });

  it('finds a window by its URL without waiting on the title of a busy one elsewhere', async () => {
    const windows = new Windows();
    open(windows).page.titleAnswer = new Promise<string>(() => undefined);
    const settings = open(windows, 'file:///app/settings.html');
    const operation = { signal: new AbortController().signal, timeoutMs: 1000, runId: 'run', attemptId: 'attempt', origin: 'test' } as OperationContext;
    const started = Date.now();
    const found = await windows.find({ url: /settings/ }, () => Promise.resolve(undefined), operation);
    expect(found.serial).toBe(settings.serial);
    expect(Date.now() - started).toBeLessThan(500);
    await expect(windows.find({ url: /preferences/ }, () => Promise.resolve(undefined), operation)).rejects.toThrow('no window matches url /preferences/; open: "file:///app/index.html", "file:///app/settings.html"');
    // With a title too, and no window at the URL, the URLs are still what the miss shows.
    await expect(windows.find({ title: 'Settings', url: /preferences/ }, () => Promise.resolve(undefined), operation)).rejects.toThrow('no window matches title Settings and url /preferences/; open: "file:///app/index.html", "file:///app/settings.html"');
  });

  it('finds the first window by its title without waiting on a busy one after it', async () => {
    const windows = new Windows();
    const first = open(windows);
    first.page.titleAnswer = Promise.resolve('Sign In');
    open(windows, 'file:///app/settings.html').page.titleAnswer = new Promise<string>(() => undefined);
    const operation = { signal: new AbortController().signal, timeoutMs: 1000, runId: 'run', attemptId: 'attempt', origin: 'test' } as OperationContext;
    const started = Date.now();
    expect((await windows.find({ title: 'Sign In' }, () => Promise.resolve(undefined), operation)).serial).toBe(first.serial);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('finds a window by its title within its time though a window before it is busy', async () => {
    const windows = new Windows();
    open(windows).page.titleAnswer = new Promise<string>(() => undefined);
    const settings = open(windows, 'file:///app/settings.html');
    settings.page.titleAnswer = Promise.resolve('Settings');
    const operation = { signal: new AbortController().signal, timeoutMs: 600, runId: 'run', attemptId: 'attempt', origin: 'test' } as OperationContext;
    const started = Date.now();
    expect((await windows.find({ title: 'Settings' }, () => Promise.resolve(undefined), operation)).serial).toBe(settings.serial);
    expect(Date.now() - started).toBeLessThan(900);
  });

  it('ends a title lookup by its own deadline though a window turns busy near the end', async () => {
    // On a fake clock, so the end is measured exactly rather than against a loaded machine's wall time.
    vi.useFakeTimers();
    try {
      const windows = new Windows();
      const { page } = open(windows);
      const started = Date.now();
      // Answers at first, then never: the last read starts with less than the title floor left.
      page.title = () => (Date.now() - started < 50 ? Promise.resolve('Sign In') : new Promise<string>(() => undefined));
      const operation = { signal: new AbortController().signal, timeoutMs: 100, runId: 'run', attemptId: 'attempt', origin: 'test' } as OperationContext;
      let endedAt = Number.POSITIVE_INFINITY;
      const lookup = windows.find({ title: 'Settings' }, () => Promise.resolve(undefined), operation).finally(() => {
        endedAt = Date.now();
      });
      const missed = expect(lookup).rejects.toThrow('no window matches title Settings');
      // Past every read's longest time, so a lookup that overruns its deadline still ends and the bound below fails.
      await vi.advanceTimersByTimeAsync(5_000);
      await missed;
      expect(endedAt - started).toBeLessThanOrEqual(100);
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes back to the window shown before when the shown one closes, else to the newest', () => {
    const windows = new Windows();
    const first = open(windows);
    const second = open(windows);
    const third = open(windows);
    windows.show(2);
    windows.show(1);
    second.page.close();
    expect(windows.current()?.serial).toBe(third.serial);
    third.page.close();
    expect(windows.current()?.serial).toBe(first.serial);
    first.page.close();
    expect(windows.current()).toBeUndefined();
    expect(() => windows.require()).toThrow(/no open window/);
  });

  it('leaves an inspector the app opened out of its windows', () => {
    const windows = new Windows();
    open(windows);
    open(windows, 'devtools://devtools/bundled/devtools_app.html');
    expect(windows.open()).toHaveLength(1);
  });

  it('binds a ref to the shown window only when the call names none, so a node of another window is stale', () => {
    const windows = new Windows();
    const first = open(windows);
    const second = open(windows);
    const shown = windows.current()!;
    expect(windows.bind({ id: nodeId(shown, 0, 'n42'), revision: '' })).toEqual({ window: shown, node: 'n42' });
    expect(() => windows.bind({ id: `${second.serial}.0.n42`, revision: '' })).toThrow(/not shown now/);
    expect(() => windows.bind({ id: 'window', revision: '' })).toThrow(/not a node of this app/);
    expect(first.serial).not.toBe(second.serial);
  });

  it('binds a ref to the window the call names, shown or not, and refuses a ref of another window', () => {
    const windows = new Windows();
    const first = open(windows);
    const second = open(windows);
    const [shown, background] = windows.open();
    const inBackground = { id: nodeId(background!, 0, 'n42'), revision: '' };
    expect(windows.bind(inBackground, screenId(background!))).toEqual({ window: background, node: 'n42' });
    expect(windows.current()).toBe(shown);
    expect(() => windows.bind(inBackground, screenId(shown!))).toThrow(expect.objectContaining({ code: 'NODE_STALE', message: expect.stringMatching(/another window than the one the call names/) }));
    expect(() => windows.bind(inBackground, FIRST_SCREEN)).toThrow(/another window than the one the call names/);
    expect(() => windows.bind({ id: nodeId(shown!, 0, 'n7'), revision: '' }, screenId(background!))).toThrow(/another window than the one the call names/);
    // The first window stays the one FIRST_SCREEN binds in once another is shown.
    windows.show(1);
    expect(windows.bind({ id: nodeId(shown!, 0, 'n7'), revision: '' }, FIRST_SCREEN)).toEqual({ window: shown, node: 'n7' });
    second.page.close();
    expect(() => windows.bind(inBackground, String(second.serial))).toThrow(expect.objectContaining({ code: 'ACTION_FAILED' }));
    expect(first.serial).not.toBe(second.serial);
  });

  it('resolves a call to the window its screen names for as long as it is open, and never another in its place', () => {
    const windows = new Windows();
    const first = open(windows);
    const second = open(windows);
    const id = String(second.serial);
    expect(windows.resolve(id)).toMatchObject({ kind: 'window', window: { serial: second.serial } });
    // Naming a window never shows it.
    expect(windows.current()?.serial).toBe(first.serial);
    second.page.close();
    expect(windows.resolve(id)).toEqual({ kind: 'closed', screen: id });
    expect(windows.resolve('99')).toEqual({ kind: 'closed', screen: '99' });
    // A window opened later gets an id of its own, never the closed one's.
    expect(open(windows).serial).not.toBe(second.serial);
    expect(windows.resolve(undefined)).toMatchObject({ kind: 'window', window: { serial: first.serial } });
  });

  it('keeps the first window first whichever is shown, closed once it closes, until a window opens with none open', () => {
    const windows = new Windows();
    expect(windows.resolve(FIRST_SCREEN)).toEqual({ kind: 'none' });
    expect(windows.resolve(undefined)).toEqual({ kind: 'none' });
    // A window named by id was open once: with none open it has closed.
    expect(windows.resolve('1')).toEqual({ kind: 'closed', screen: '1' });
    const first = open(windows);
    const second = open(windows);
    windows.show(1);
    expect(windows.current()?.serial).toBe(second.serial);
    expect(windows.first()?.serial).toBe(first.serial);
    expect(windows.resolve(FIRST_SCREEN)).toMatchObject({ kind: 'window', window: { serial: first.serial } });
    first.page.close();
    expect(windows.first()).toBeUndefined();
    expect(windows.resolve(FIRST_SCREEN)).toEqual({ kind: 'closed', screen: FIRST_SCREEN });
    expect(closedScreen(FIRST_SCREEN)).toMatchObject({ code: 'ACTION_FAILED', message: 'the first screen, the one `screen` stays on, has closed; context.screens() lists the open ones' });
    // A window that opens beside another does not become first.
    const third = open(windows);
    expect(windows.resolve(FIRST_SCREEN)).toEqual({ kind: 'closed', screen: FIRST_SCREEN });
    second.page.close();
    third.page.close();
    // No window is open: none has closed under the name, and the next to open takes it.
    expect(windows.resolve(FIRST_SCREEN)).toEqual({ kind: 'none' });
    const fourth = open(windows);
    expect(windows.resolve(FIRST_SCREEN)).toMatchObject({ kind: 'window', window: { serial: fourth.serial } });
  });

  it('takes the window a launch ended on as the first, and forgets it when the app quits', () => {
    const windows = new Windows();
    open(windows);
    const loaded = open(windows);
    windows.startOn(windows.show(1));
    expect(windows.first()?.serial).toBe(loaded.serial);
    windows.clear();
    expect(windows.first()).toBeUndefined();
    expect(windows.resolve(FIRST_SCREEN)).toEqual({ kind: 'none' });
    const next = open(windows);
    expect(windows.first()?.serial).toBe(next.serial);
  });

  it('refuses a ref from a document the window has left, whose node numbers the next document reuses', () => {
    const windows = new Windows();
    const { page } = open(windows);
    const shown = windows.current()!;
    const before = nodeId(shown, page.generation, 'n7');
    page.generation += 1;
    expect(() => windows.bind({ id: before, revision: '' })).toThrow(/a document the window no longer shows/);
    expect(windows.bind({ id: nodeId(shown, page.generation, 'n7'), revision: '' })).toEqual({ window: shown, node: 'n7' });
  });

  it('refuses to close the only window, and a window that is not there', () => {
    const windows = new Windows();
    open(windows);
    expect(() => windows.closable(0)).toThrow(/only window/);
    expect(() => windows.closable(3)).toThrow(/has 1 window open/);
    open(windows);
    expect(windows.closable(1).serial).toBe(2);
  });

  it('keeps a crashed window marked until it loads again, and forgets everything when the app quits', () => {
    const windows = new Windows();
    const { page } = open(windows);
    const shown = windows.current()!;
    windows.markCrashed(page as unknown as PageTarget);
    expect(windows.isCrashed(shown)).toBe(true);
    windows.markLoaded(page as unknown as PageTarget);
    expect(windows.isCrashed(shown)).toBe(false);
    windows.clear();
    expect(windows.open()).toEqual([]);
    expect(windows.current()).toBeUndefined();
  });
});

/**
 * A fixture context that runs each declared method under the timeout it
 * declares, as the harness does (`FixtureOperation.timeout`): the action
 * timeout by default, the one a function returns, none of its own for false.
 * A copy of `FixtureRecorder.run` in core's `src/run/fixture-recording.ts`,
 * which an engine's tests cannot import: keep the two in step.
 */
function timedContext(actionMs: number): EngineFixtureContext {
  const signal = new AbortController().signal;
  return {
    timeouts: { test: 30_000, action: actionMs, assertion: actionMs },
    signal,
    operation: (timeoutMs?: number) => ({ signal, timeoutMs: timeoutMs ?? actionMs, runId: 'run', attemptId: 'attempt', origin: 'test' }) as OperationContext,
    expectable: <T extends object>(target: T) => target,
    fixture<T extends object>(name: string, surface: T, operations: Record<string, FixtureOperation>): T {
      for (const [key, operation] of Object.entries(operations)) {
        const method: unknown = Reflect.get(surface, key);
        if (typeof method !== 'function' || operation.kind === undefined) continue;
        Reflect.set(surface, key, (...args: unknown[]) => {
          const declared = typeof operation.timeout === 'function' ? operation.timeout(...args) : operation.timeout;
          const pending = method.apply(surface, args) as Promise<unknown>;
          if (declared === false) return pending;
          const ms = stepTimeout(declared, `${name}.${key}`) ?? actionMs;
          return withTimeout(pending, ms, () => new TestError('ACTION_FAILED', `${name}.${key} exceeded its timeout of ${ms}ms`));
        });
      }
      return surface;
    },
  } as unknown as EngineFixtureContext;
}

describe('electron.window', () => {
  it('names the open windows when a window turns busy as the lookup ends', async () => {
    // On a fake clock, so the last title read ends exactly at the operation's end.
    vi.useFakeTimers();
    try {
      const windows = new Windows();
      open(windows).page.titleAnswer = Promise.resolve('Sign In');
      const { page } = open(windows, 'file:///app/settings.html');
      const started = Date.now();
      // Answers until the lookup's wait ends, then never: the last read starts there and runs to the operation's end.
      page.title = () => (Date.now() - started < 900 ? Promise.resolve('Preferences') : new Promise<string>(() => undefined));
      const surface = { findWindow: (which: WindowMatcher, operation: OperationContext) => windows.find(which, () => Promise.resolve(undefined), operation) } as unknown as ElectronSurface;
      const electron = createElectronFixture(surface, timedContext(5_000));
      const missed = expect(electron.window({ title: 'Settings' }, { timeout: 1000 })).rejects.toThrow('no window matches title Settings; open: "Sign In", ""');
      await vi.advanceTimersByTimeAsync(5_000);
      await missed;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('inDocument', () => {
  const windowAt = (page: { generation: number }): AppWindow => ({ page, serial: 1 }) as unknown as AppWindow;

  it('answers a read the document stayed under, and passes on its own failure', async () => {
    const page = { generation: 3 };
    expect(await inDocument(windowAt(page), 3, () => Promise.resolve('read'))).toBe('read');
    await expect(inDocument(windowAt(page), 3, () => Promise.reject(new Error('its own')))).rejects.toThrow('its own');
  });

  it('makes a read stale when the document changed under it, whether it answered or failed', async () => {
    const page = { generation: 3 };
    const navigate = <T>(outcome: () => Promise<T>) => (): Promise<T> => {
      page.generation += 1;
      return outcome();
    };
    await expect(inDocument(windowAt(page), 3, navigate(() => Promise.resolve('mixed')))).rejects.toMatchObject({ code: 'NODE_STALE', retryable: true });
    await expect(inDocument(windowAt(page), 4, navigate(() => Promise.reject(new Error('Cannot find context with specified id'))))).rejects.toMatchObject({ code: 'NODE_STALE' });
  });
});

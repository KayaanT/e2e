/**
 * The desktop members on `context`: what a test asks of the desktop itself rather than of
 * a control on screen. Each call is recorded as a `context.<method>` step
 * bounded by the action timeout.
 */

import { ConfigurationError, Deadline, EngineError, pollCondition, TestError, type EngineCall, type EngineStepFactory, type RevocableHandle } from '@e2e-dev/core/engine';
import type { DesktopPlatform } from './options.ts';
import type { DesktopSurface, OpenWindow } from './surface.ts';

/** How long before a step's end a wait for a window gives up, at most. */
const WAIT_MARGIN_MS = 250;

/**
 * One window of the running app. The same window is the same object for as
 * long as it stays open. Its reads ask the OS, so each is a promise.
 * @deprecated Use the window as a screen: `context.screens()` and `context.waitForScreen()` give a `WindowScreen`. Removed no earlier than June 7, 2027.
 */
export interface DesktopWindow {
  /** The window's current title. Rejects with `ACTION_FAILED` when it has closed. */
  title(): Promise<string>;
  /** Whether this is the active window, the one `context` and the agent act on. A test's `screen` stays on the app's first window. */
  isActive(): Promise<boolean>;
  /** Whether the window has closed. */
  isClosed(): Promise<boolean>;
  /**
   * Makes this the active window, whichever window has focus, until it closes
   * or the app quits. Rejects with `ACTION_FAILED` when it has closed.
   */
  activate(): Promise<void>;
  /**
   * Closes the window as its close button does. When it was the active
   * window, the focused window is the active one again. Rejects with
   * `ACTION_FAILED` when the window has no close button or stays open, as
   * one that asks to save its changes does: its button was pressed.
   */
  close(): Promise<void>;
}

/**
 * Which window `desktop.window` finds: the first whose title matches, a string exactly or a RegExp.
 * @deprecated Use `ScreenMatcher` from `e2e` with `context.waitForScreen()`. Removed no earlier than June 7, 2027.
 */
export interface WindowMatcher {
  readonly title: string | RegExp;
}

/** Deterministic desktop management exposed to tests as `desktop`. */
export interface Desktop {
  /** The OS the app runs on. */
  readonly platform: DesktopPlatform;
  /**
   * The app's open windows.
   * @deprecated Use `context.screens()`. Removed no earlier than June 7, 2027.
   */
  windows(): Promise<readonly DesktopWindow[]>;
  /**
   * Runs a trigger and waits for the window it opens, then resolves with that
   * window once it is the active one. Rejects with `ACTION_FAILED` when no
   * window opens within `timeout` milliseconds, or else the action timeout.
   * @deprecated Use `context.waitForScreen()`, and `activate()` on the screen it gives when the agent or `context.keyboard` must act on it. Removed no earlier than June 7, 2027.
   */
  waitForWindow(trigger: () => Promise<void>, options?: { readonly timeout?: number }): Promise<DesktopWindow>;
  /**
   * The first open window whose title matches, waiting for it to open up to
   * `timeout` milliseconds or else the action timeout. It does not become
   * active; call `activate()`.
   * @deprecated Use `context.waitForScreen({ title })`. Removed no earlier than June 7, 2027.
   */
  window(which: WindowMatcher, options?: { readonly timeout?: number }): Promise<DesktopWindow>;
  /** The keyboard, for whatever has focus in the active window. */
  readonly keyboard: {
    /**
     * Presses one key, or a combo such as `ControlOrMeta+2`: for an app with
     * no control that takes keyboard focus. Without `physicalInput` the active
     * window must be the app's key window.
     */
    press(key: string): Promise<void>;
    /** Types text into the focused field, key by key. */
    type(text: string): Promise<void>;
  };
  /**
   * Ends the app at once, with the processes it started, as the end of every test does: its quit handlers do not run.
   * An app that the app opened through LaunchServices (`NSWorkspace`, `open`) keeps running, and so does a process it
   * started as another user (`sudo`).
   * `app.open()` launches it again.
   */
  closeApp(): Promise<void>;
}

/**
 * What a desktop target adds to `context`, flat: every `Desktop` member but
 * `platform`, which is `context.platform`, and the window calls
 * `context.screens()` and `context.waitForScreen()` replace.
 */
export type DesktopMembers = Omit<Desktop, 'platform' | 'windows' | 'window' | 'waitForWindow'>;

/** What `context.metadata` reads on a desktop target. */
export interface DesktopMetadata {
  /** The version of the package the native driver came from. */
  readonly driverVersion: string;
}

/**
 * What a desktop handle adds over a context: its flat members, its
 * metadata, and the deprecated `desktop` fixture, each call recorded as a
 * step through `step`. Each call reads the handle's surface through `held`,
 * so one made after the context closed fails with `INVALID_STATE`.
 */
export function createDesktop(held: Pick<RevocableHandle<DesktopSurface>, 'value'>, step: EngineStepFactory): { readonly members: DesktopMembers; readonly metadata: DesktopMetadata; readonly desktop: Desktop } {
  const all = createMembers(held, step);
  const metadata: DesktopMetadata = {
    get driverVersion() {
      return held.value.driverVersion;
    },
  };
  const { windows: _windows, window: _window, waitForWindow: _waitForWindow, ...members } = all;
  return { members, metadata, desktop: { platform: held.value.platform, ...all } };
}

function createMembers(held: Pick<RevocableHandle<DesktopSurface>, 'value'>, step: EngineStepFactory): Omit<Desktop, 'platform'> {
  /**
   * One window handle per window id, which the window server gives to no
   * other window while this one is open, so a window is one object in this
   * `context`. Kept here, not per engine handle: each records its
   * calls as steps of this `extend`.
   */
  const handles = new Map<string, DesktopWindow>();
  const read = async (id: string, call: EngineCall): Promise<OpenWindow | undefined> => (await held.value.windows(call)).find((window) => window.id === id);
  const windowOf = ({ id }: OpenWindow): DesktopWindow => {
    const known = handles.get(id);
    if (known !== undefined) return known;
    const made: DesktopWindow = {
      title: step({ name: 'window.title' }, async (call) => {
        const window = await read(id, call);
        if (window === undefined) throw new TestError('ACTION_FAILED', 'the window has closed; desktop.windows() lists the open ones');
        return window.title;
      }),
      isActive: step({ name: 'window.isActive' }, async (call) => (await read(id, call))?.active === true),
      isClosed: step({ name: 'window.isClosed' }, async (call) => (await read(id, call)) === undefined),
      activate: step({ name: 'window.activate' }, (call) => held.value.activateWindow(id, call)),
      close: step({ name: 'window.close' }, (call) => held.value.closeWindow(id, call)),
    };
    handles.set(id, made);
    return made;
  };
  /**
   * Reads the open windows until `pick` finds one, or `waitMs` ends. Each
   * read keeps the call's own budget, so a wait with little time left still
   * looks once.
   */
  const waitFor = async (pick: (windows: readonly OpenWindow[]) => OpenWindow | undefined, call: EngineCall, waitMs: number, timedOut: (windows: readonly OpenWindow[]) => string): Promise<OpenWindow> => {
    let windows: readonly OpenWindow[] = [];
    let found: OpenWindow | undefined;
    await pollCondition({
      // A little before the step's own end, so the wait reports what it waited for rather than a bare timeout.
      deadline: new Deadline(Math.max(1, waitMs - Math.min(WAIT_MARGIN_MS, waitMs / 10))),
      signal: call.signal,
      negated: false,
      evaluate: async () => {
        try {
          windows = await held.value.windows(call);
        } catch (cause) {
          // An app busy opening its window does not answer its list in time: the next read may.
          if (cause instanceof EngineError && cause.retryable) return false;
          throw cause;
        }
        found = pick(windows);
        return found !== undefined;
      },
      onTimeout: () => new TestError('ACTION_FAILED', timedOut(windows)),
    });
    if (found === undefined) throw new TestError('ACTION_FAILED', timedOut(windows));
    return found;
  };
  return {
    windows: step({ name: 'desktop.windows' }, async (call) => (await held.value.windows(call)).map(windowOf)),
    waitForWindow: step(
      { name: 'desktop.waitForWindow', timeout: (_trigger: () => Promise<void>, options?: { readonly timeout?: number }) => options?.timeout },
      async (call, trigger: () => Promise<void>, _options?: { readonly timeout?: number }) => {
        if (typeof trigger !== 'function') throw new ConfigurationError('INVALID_ARGUMENT', 'desktop.waitForWindow() takes the function that opens the window');
        const waitMs = call.timeoutMs;
        const before = new Set((await held.value.windows(call)).map((window) => window.id));
        const started = Date.now();
        // The trigger is test code: its error is reported as it is.
        await trigger();
        const triggerMs = Date.now() - started;
        const opened = await waitFor(
          // Not a dialog macOS put over the app, which `screen` never reads on its own either.
          (windows) => windows.find((window) => window.readable && !before.has(window.id)),
          call,
          waitMs - triggerMs,
          () => `no window opened within ${waitMs}ms; the trigger resolved after ${triggerMs}ms`,
        );
        await held.value.activateWindow(opened.id, call);
        return windowOf(opened);
      },
    ),
    window: step(
      {
        name: 'desktop.window',
        timeout: (_which: WindowMatcher, options?: { readonly timeout?: number }) => options?.timeout,
        label: (which: WindowMatcher) => String((which as WindowMatcher | undefined)?.title),
      },
      async (call, which: WindowMatcher, _options?: { readonly timeout?: number }) => {
        if (typeof which !== 'object' || which === null || (typeof which.title !== 'string' && !(which.title instanceof RegExp))) {
          throw new ConfigurationError('INVALID_ARGUMENT', 'desktop.window() takes { title }, a string or a RegExp; desktop.windows() lists every window');
        }
        const { title } = which;
        // Without the flags that make a RegExp remember where its last match ended.
        const pattern = typeof title === 'string' ? undefined : new RegExp(title.source, title.flags.replace(/[gy]/g, ''));
        const matches = (window: OpenWindow): boolean => (pattern === undefined ? window.title === title : pattern.test(window.title));
        return windowOf(
          await waitFor(
            (windows) => windows.find(matches),
            call,
            call.timeoutMs,
            (windows) => `no window has the title ${String(title instanceof RegExp ? title : JSON.stringify(title))}; open: ${windows.map((window) => JSON.stringify(window.title)).join(', ') || 'none'}`,
          ),
        );
      },
    ),
    keyboard: {
      press: step({ name: 'context.keyboard.press', label: (key: string) => key }, async (call, key: string) => {
        await held.value.pressKey(key, call);
      }),
      type: step({ name: 'context.keyboard.type', label: (text: string) => (typeof text === 'string' ? `${text.length} chars` : '') }, async (call, text: string) => {
        if (typeof text !== 'string') throw new ConfigurationError('INVALID_ARGUMENT', 'context.keyboard.type() takes the text to type');
        await held.value.typeText(text, { replace: false }, call);
      }),
    },
    closeApp: step({ name: 'context.closeApp' }, async (call) => {
      await held.value.closeApp(call.signal, call.timeoutMs);
    }),
  };
}

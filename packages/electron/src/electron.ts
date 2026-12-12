/**
 * What an `electron()` target adds to `context`, flat, and the deprecated
 * `electron` fixture: what a test asks of the Electron app itself rather
 * than of a control in a window. Each call is recorded as an
 * `electron.<method>` step bounded by the action timeout unless it says
 * otherwise.
 */

import { types } from 'node:util';
import {
  ConfigurationError,
  expectable,
  isSecret,
  TestError,
  type EngineCall,
  type EngineStepFactory,
  type Expectable,
  type Screen,
} from '@e2e-dev/core/engine';
import { sendWheel, typeKeys } from './actions.ts';
import { hasKey, type MouseButton } from './cdp/input.ts';
import type { DialogHandler } from './dialogs.ts';
import { unsupported } from './errors.ts';
import { WindowConditions } from './expectation.ts';
import { holdsSecret, selectorLocator, timeoutOption } from './fixture-arguments.ts';
import type { Electron, ElectronContextMembers, ElectronExpectation, ElectronExtension, ElectronLaunchOptions, ElectronMainModule, ElectronMetadata, ElectronPressOptions, ElectronWindow, WindowMatcher } from './fixtures.ts';
import { checkLaunchOptions } from './options.ts';
import { createScreenMembers } from './screen-members.ts';
import type { ElectronSurface } from './surface.ts';
import type { AppWindow } from './windows.ts';

/**
 * What an `electron()` target adds over a handle: the app's members flat on
 * `context`, its versions in `context.metadata`, the deprecated `electron`
 * fixture (the same object as the members), and each screen's own members.
 * `step` records each call as a step of the attempt, within its budget; a
 * call that names no screen goes to the shown window, as `focused` does.
 */
export function electronExtension(surface: ElectronSurface, step: EngineStepFactory, focused: Screen): ElectronExtension {
  const { electron, members } = createElectron(surface, step, focused);
  return {
    context: members,
    metadata: electronMetadata(surface),
    aliases: { electron },
    screen: (screen, _info, screenStep) => createScreenMembers(surface, screen, screenStep),
  };
}

/** `context.metadata` for one handle: the versions its last launch reported, else the installed binary's, read on each access. */
function electronMetadata(surface: ElectronSurface): ElectronMetadata {
  const fact = (name: string): string | undefined => {
    const value = surface.info()[name];
    return value === undefined || value === '' ? undefined : value;
  };
  return {
    get version() {
      return fact('electron');
    },
    get chromium() {
      return fact('chromium');
    },
  };
}

/**
 * The window conditions every `context` over one surface shares,
 * however many times the engine's `extend` builds one. Window handles are
 * not shared: each records its calls as steps of the `extend` that made it,
 * so they are kept per `context`.
 */
const sharedConditions = new WeakMap<ElectronSurface, WindowConditions>();

function conditionsOf(surface: ElectronSurface): WindowConditions {
  let conditions = sharedConditions.get(surface);
  if (conditions === undefined) sharedConditions.set(surface, (conditions = new WindowConditions(surface)));
  return conditions;
}

/** The `Electron` members kept on the deprecated `electron` only: screens and `screen.locator()` replace them on `context`. */
const ALIAS_ONLY = ['activeWindow', 'windows', 'window', 'waitForWindow', 'locator'] as const satisfies readonly (keyof Electron)[];

/** The members flat on `context` and the deprecated `electron`, over one surface; `context` leaves out what only the alias keeps. */
function createElectron(surface: ElectronSurface, step: EngineStepFactory, focused: Screen): { readonly electron: Electron; readonly members: ElectronContextMembers } {
  const conditions = conditionsOf(surface);
  /** One handle per window, so a window is one object in this `context`. */
  const handles = new WeakMap<AppWindow, ElectronWindow>();
  const windowStep = <Args extends unknown[], Result>(api: string, run: (call: EngineCall, window: AppWindow, ...args: Args) => Promise<Result>) =>
    (window: AppWindow) => step<Args, Result>({ name: `window.${api}` }, (call, ...args) => run(call, window, ...args));
  const title = windowStep<[], string>('title', (call, window) => surface.windowTitle(window, call));
  const windowUrl = windowStep<[], string>('url', (_call, window) => Promise.resolve(window.page.url()));
  const evaluateIn = windowStep<[(arg: unknown) => unknown, unknown], unknown>('evaluate', async (call, window, fn, arg) => {
    if (holdsSecret(arg)) throw new ConfigurationError('POLICY_DENIED', 'window.evaluate cannot take a secret as its argument: fill it into a field with locator.fill');
    return await surface.evaluateInWindow(window, fn, arg, call);
  });
  const reload = windowStep<[], void>('reload', (call, window) => surface.reloadWindow(window, call));
  const activate = windowStep<[], void>('activate', (call, window) => surface.activateWindow(window, call));
  const close = windowStep<[], void>('close', (call, window) => surface.closeWindow(window, call));
  const handle = (window: AppWindow): ElectronWindow => {
    const known = handles.get(window);
    if (known !== undefined) return known;
    const evaluate = evaluateIn(window);
    const made: ElectronWindow = {
      title: title(window),
      url: windowUrl(window),
      isActive: () => surface.isActiveWindow(window),
      isClosed: () => window.page.isClosed(),
      evaluate: <R, A>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R> => evaluate(fn as (arg: unknown) => unknown, arg) as Promise<R>,
      reload: reload(window),
      activate: activate(window),
      close: close(window),
    };
    handles.set(window, made);
    return made;
  };
  const mouseButton = (options: { readonly button?: MouseButton } | undefined): MouseButton => {
    const chosen = options?.button ?? 'left';
    if (chosen !== 'left' && chosen !== 'right' && chosen !== 'middle') throw new TestError('INVALID_ARGUMENT', "context.mouse takes { button: 'left' | 'right' | 'middle' }");
    return chosen;
  };
  const numbers = (call: string, ...values: readonly unknown[]): void => {
    if (values.some((value) => typeof value !== 'number' || !Number.isFinite(value))) throw new TestError('INVALID_ARGUMENT', `context.mouse.${call} takes two numbers`);
  };
  const plainText = (value: unknown, method: string): string => {
    if (isSecret(value)) throw new ConfigurationError('POLICY_DENIED', `context.keyboard.${method} cannot take a secret: fill it into a field with locator.fill`);
    if (typeof value !== 'string') throw new TestError('INVALID_ARGUMENT', `context.keyboard.${method} takes a string`);
    return value;
  };
  const keyLabel = (key: unknown): string => String(key);
  const pressLabel = (key: unknown, options?: ElectronPressOptions): string => `${String(key)}${typeof options === 'object' && options !== null && options.native === true ? ' (native)' : ''}`;
  const charsLabel = (value: unknown): string => `${typeof value === 'string' ? [...value].length : 0} chars`;
  /** Typing with a delay between keys, which asks for time on top of the action. */
  const paced = (options?: { readonly delay?: number }): boolean => {
    const delay = options?.delay;
    return typeof delay === 'number' && Number.isFinite(delay) && delay > 0;
  };
  const holdKey = (direction: 'down' | 'up') =>
    step({ name: `context.keyboard.${direction}`, label: keyLabel }, async (call, key: string) => {
      const name = plainText(key, direction);
      if (!hasKey(name)) throw unsupported(`the keyboard has no key ${JSON.stringify(name)}: name a key such as "Shift" or "Enter", or a character of a US keyboard`);
      await surface.input(`keyboard.${direction}`, (window, budget) => budget.send(() => window.page.keyboard[direction](name)), call);
    });
  const windowTimeout = (_trigger: unknown, options?: { readonly timeout?: number }): number | undefined => timeoutOption(options);
  const evaluate = step({ name: 'context.evaluate' }, async (call, fn: (electron: ElectronMainModule, arg: unknown) => unknown, arg: unknown) => {
    // A secret handle would reach the main process as its name and purpose, never its value: refused, as every JSON sink refuses one.
    if (holdsSecret(arg)) throw new ConfigurationError('POLICY_DENIED', 'context.evaluate cannot take a secret as its argument: resolve the value in the test and pass a string, or keep it out of the main process');
    return await surface.evaluate(fn, arg, call);
  });
  const electron: Omit<Electron, keyof Expectable<ElectronExpectation>> = {
    waitForURL: step({ name: 'context.waitForURL', verifies: true, label: (url: string | RegExp) => String(url), timeout: (_url, options?: { readonly timeout?: number }) => timeoutOption(options) ?? 'assertion' }, (call, url: string | RegExp, options?: { readonly timeout?: number }) =>
      conditions.waitForURL(url, options, call),
    ),
    get userDataDir() {
      return surface.dataDirectory();
    },
    launch: step({ name: 'context.launch', timeout: (options?: ElectronLaunchOptions) => timeoutOption(options) ?? 'test' }, async (call, options?: ElectronLaunchOptions) => {
      // A secret would reach the app's command line or environment, where any process can read it.
      if (holdsSecret(options)) throw new ConfigurationError('POLICY_DENIED', 'context.launch() cannot take a secret in its arguments or variables');
      const extra = checkLaunchOptions(options, surface.root);
      await surface.launchWith(extra, call);
    }),
    activeWindow: () => handle(surface.shownWindow()),
    keyboard: {
      press: step({ name: 'context.keyboard.press', label: pressLabel }, async (call, key: string, options?: ElectronPressOptions) => {
        const native = options?.native === undefined ? false : options.native;
        if (typeof native !== 'boolean') throw new TestError('INVALID_ARGUMENT', 'context.keyboard.press({ native }) takes a boolean');
        const pressed = plainText(key, 'press');
        await (native ? surface.pressNativeKey(pressed, call) : surface.pressKey(pressed, call));
      }),
      down: holdKey('down'),
      up: holdKey('up'),
      type: step(
        // A delay per character can outlast the action timeout: paced typing gets the test's.
        { name: 'context.keyboard.type', label: (value: string) => charsLabel(value), timeout: (_value: string, options?: { readonly delay?: number }) => (paced(options) ? 'test' : 'action') },
        async (call, value: string, options?: { readonly delay?: number }) => {
          const delay = options?.delay ?? 0;
          if (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0) throw new TestError('INVALID_ARGUMENT', 'context.keyboard.type({ delay }) takes a number of milliseconds');
          const typed = plainText(value, 'type');
          await surface.input('keyboard.type', (window, budget) => typeKeys(window, typed, delay, budget), call);
        },
      ),
      insertText: step({ name: 'context.keyboard.insertText', label: charsLabel }, async (call, value: string) => {
        const inserted = plainText(value, 'insertText');
        await surface.input('keyboard.insertText', (window, budget) => budget.send(() => window.page.keyboard.insertText(inserted)), call);
      }),
    },
    mouse: {
      move: step({ name: 'context.mouse.move' }, async (call, x: number, y: number) => {
        numbers('move(x, y)', x, y);
        await surface.input('mouse.move', (window, budget) => budget.send(() => window.page.mouse.move(x, y)), call);
      }),
      down: step({ name: 'context.mouse.down' }, async (call, options?: { readonly button?: MouseButton }) => {
        const pressed = mouseButton(options);
        await surface.input('mouse.down', (window, budget) => budget.send(() => window.page.mouse.down(pressed)), call);
      }),
      up: step({ name: 'context.mouse.up' }, async (call, options?: { readonly button?: MouseButton }) => {
        const released = mouseButton(options);
        await surface.input('mouse.up', (window, budget) => budget.send(() => window.page.mouse.up(released)), call);
      }),
      wheel: step({ name: 'context.mouse.wheel' }, async (call, deltaX: number, deltaY: number) => {
        numbers('wheel(deltaX, deltaY)', deltaX, deltaY);
        await surface.input('mouse.wheel', (window, budget) => sendWheel(budget, window, deltaX, deltaY), call);
      }),
    },
    menu: {
      items: step({ name: 'context.menu.items' }, (call) => surface.menuItems(call)),
      click: step(
        { name: 'context.menu.click', label: (path: readonly (string | RegExp)[]) => (Array.isArray(path) ? path.map(String).join(' > ') : ''), timeout: (_path, options?: { readonly timeout?: number }) => timeoutOption(options) },
        async (call, path: readonly (string | RegExp)[], _options?: { readonly timeout?: number }) => {
          // `Array.from` reads a hole as undefined, which `every` would skip.
          if (!Array.isArray(path) || path.length === 0 || !Array.from(path).every(isPattern)) {
            throw new TestError('INVALID_ARGUMENT', "context.menu.click() takes the item's path from the menu bar down, a string or a RegExp per level: ['File', 'Save']");
          }
          await surface.clickMenu(path, call);
        },
      ),
    },
    evaluate: <R, A>(fn: (electron: ElectronMainModule, arg: A) => R | Promise<R>, arg?: A): Promise<R> => evaluate(fn as (electron: ElectronMainModule, arg: unknown) => unknown, arg) as Promise<R>,
    windows: () => surface.openWindows().map(handle),
    waitForWindow: step({ name: 'electron.waitForWindow', timeout: windowTimeout }, async (call, trigger: () => Promise<void>, _options?: { readonly timeout?: number }) => {
      if (typeof trigger !== 'function') throw new TestError('INVALID_ARGUMENT', 'electron.waitForWindow() takes the function that opens the window');
      return handle(await surface.waitForWindow(trigger, call));
    }),
    window: step(
      { name: 'electron.window', label: (which: WindowMatcher) => (typeof which === 'object' && which !== null ? JSON.stringify({ title: patternText(which.title), url: patternText(which.url) }) : ''), timeout: windowTimeout },
      async (call, which: WindowMatcher, _options?: { readonly timeout?: number }) => {
        if (typeof which !== 'object' || which === null || (which.title === undefined && which.url === undefined)) {
          throw new TestError('INVALID_ARGUMENT', 'electron.window() takes { title } or { url }; electron.windows() lists every window');
        }
        // Anything else would read as an empty pattern and match every window.
        if (!(which.title === undefined || isPattern(which.title)) || !(which.url === undefined || isPattern(which.url))) throw new TestError('INVALID_ARGUMENT', 'electron.window() takes a string or a RegExp for title and url');
        return handle(await surface.findWindow(which, call));
      },
    ),
    waitForDownload: step({ name: 'context.waitForDownload', timeout: windowTimeout }, async (call, trigger: () => Promise<void>, _options?: { readonly timeout?: number }) => {
      if (typeof trigger !== 'function') throw new TestError('INVALID_ARGUMENT', 'context.waitForDownload() takes the function that starts the download');
      const file = await surface.waitForDownload(trigger, call);
      return { path: file.path, absolutePath: file.path, suggestedFilename: file.suggestedFilename };
    }),
    // A step, so the harness records the registration as `context.onDialog`.
    onDialog: step({ name: 'context.onDialog' }, async (_call, handler: DialogHandler) => {
      if (handler !== 'accept' && handler !== 'dismiss' && typeof handler !== 'function') {
        throw new TestError('INVALID_ARGUMENT', "context.onDialog() takes 'accept', 'dismiss', or a function that answers the dialog");
      }
      const off = surface.onDialog(handler);
      return () => {
        off();
        return Promise.resolve();
      };
    }),
    locator: (selector) => selectorLocator(focused, selector, 'electron.locator()'),
  };
  // Copied by descriptor, so `userDataDir` stays a getter read on each access.
  const descriptors: Record<PropertyKey, PropertyDescriptor> = Object.getOwnPropertyDescriptors(electron);
  for (const key of ALIAS_ONLY) delete descriptors[key];
  const members = Object.defineProperties({}, descriptors) as Omit<ElectronContextMembers, keyof Expectable<ElectronExpectation>>;
  const matchers = () => conditions.expectation(step);
  return { electron: expectable(electron, matchers), members: expectable(members, matchers) };
}

/**
 * Whether a value is a window matcher's title or url pattern: a string, or a
 * RegExp from any realm (`vm`, another frame), whose source and flags the
 * lookup reads.
 */
function isPattern(value: unknown): value is string | RegExp {
  return typeof value === 'string' || types.isRegExp(value);
}

/** A pattern as a step's label shows it; nothing for a value that is none, which `electron.window()` then refuses. */
function patternText(value: unknown): string | undefined {
  return isPattern(value) ? String(value) : undefined;
}

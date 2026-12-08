/**
 * The desktop engine for e2e: a desktop body built with the public
 * `defineEngine`, validated by the same rules and graded by the same
 * capabilities as any other engine. Core imports nothing from here; this
 * package imports the contract from `@e2e-dev/core/engine` and contributes the
 * `desktop` fixture the way the browser engine contributes `browser`.
 */

import { createRequire } from 'node:module';
import { ConfigurationError, defineEngine, type EngineAppCheckInfo, type EngineAppDeclaration, type EngineHandle, type EngineIsolation, type LocatorActionKind, type PointerActionKind } from '@e2e-dev/core/engine';
import { createDesktopFixture } from './desktop.ts';
import type { DesktopFixtures } from './fixtures.ts';
import { hostPlatform, requireSupportedOS, resolveOptions, unsupportedPlatform, type DesktopOptions, type DesktopPlatform } from './options.ts';
import { DesktopSurface } from './surface.ts';

/**
 * What `perform` honors without physical input: the accessibility API (UI
 * Automation on Windows), and keys sent into the app's own event queue (its
 * window's message queue on Windows), which reach its key window while it
 * stays in the background. On Windows a key combo with a modifier (other than
 * Shift with a letter) needs the real keyboard, so the driver refuses it
 * without physical input.
 */
const ACTIONS: readonly LocatorActionKind[] = ['tap', 'secondaryTap', 'fill', 'clear', 'check', 'uncheck', 'focus', 'scrollIntoView', 'selectOption', 'swipe', 'press'];

/** What physical input adds: a double click and the pointer over a control, which need the real pointer, and taps at a point. */
const PHYSICAL_ACTIONS: readonly LocatorActionKind[] = [...ACTIONS, 'doubleTap', 'hover'];
const PHYSICAL_POINTER_ACTIONS: readonly PointerActionKind[] = ['tap', 'doubleTap', 'secondaryTap', 'hover'];

/**
 * The handle `desktop()` returns. Declared here so a config's inferred type
 * names this package: a project sees `@e2e-dev/core` only through its
 * dependencies, and TypeScript cannot write that path in a declaration.
 */
export interface DesktopEngine<Platform extends string = string, Isolation extends EngineIsolation = EngineIsolation>
  extends EngineHandle<DesktopFixtures, Platform, Isolation> {}

/**
 * Creates one desktop engine: it drives the target's app on this machine,
 * a macOS or a Windows one, one worker at a time. Its platform label is the
 * OS the config loads on (`macos` or `windows`), so a test's `platforms`
 * picks the OS it runs on. A test launches the app with `app.open()`;
 * every test ends with the app quit. A config that names it loads on any OS,
 * and its other targets run elsewhere when `--target` picks them; a run that
 * includes this target stops before any test starts on any other OS.
 */
export function desktop(options: DesktopOptions = {}): DesktopEngine<DesktopPlatform, 'attempt'> {
  const resolved = resolveOptions(options);
  // Off macOS and Windows the label is never used: the run stops in `prepare`.
  const platform = hostPlatform() ?? 'macos';
  const surface = new DesktopSurface(resolved, platform);
  const physical = resolved.physicalInput;
  return defineEngine<DesktopFixtures, DesktopPlatform, 'attempt'>({
    name: 'desktop',
    version: ownVersion(),
    spiVersion: 1,
    platform,
    workers: 1,
    launchArgumentValues: true,
    prepare: () => {
      requireSupportedOS();
      return surface.prepare();
    },
    doctor: async (info) =>
      hostPlatform() === undefined ? [{ id: 'platform', status: 'fail' as const, message: unsupportedPlatform() }] : await surface.doctor(info),
    init: (info) => {
      requireSupportedOS();
      return surface.init(info);
    },
    startAttempt: (context) => surface.startAttempt(context),
    endAttempt: (context) => surface.endAttempt(context),
    dispose: (context) => surface.dispose(context),
    observe: (operation, observeOptions) => surface.observe(operation, observeOptions),
    locate: (expression, operation) => surface.locate(expression, operation),
    perform: (ref, action, operation) => surface.perform(ref, action, operation),
    actions: physical ? PHYSICAL_ACTIONS : ACTIONS,
    ...(physical
      ? { performAt: (point, action, operation) => surface.performAt(point, action, operation), pointerActions: PHYSICAL_POINTER_ACTIONS }
      : {}),
    // Keystrokes into whatever has focus: into the app's event queue, or with `physicalInput` through the real keyboard.
    keyboard: {
      type: (text, keyboardOptions, operation) => surface.typeText(text, keyboardOptions, operation),
      press: (key, operation) => surface.pressKey(key, operation),
    },
    validateApp: (app, info) => validateApp(app, info),
    // No `open`: a desktop app has no URL, so the runner serves `app.open()`
    // with `restart`, a fresh launch of the target's app.
    session: {
      restart: (operation) => surface.restart(operation),
    },
    artifacts: {
      screenshot: (label, operation) => surface.screenshot(label, operation),
    },
    // No `open`: only the app opens a window.
    screens: {
      list: (operation) => surface.screens(operation),
      activate: (id, operation) => surface.activateScreen(id, operation),
      close: (id, operation) => surface.closeScreen(id, operation),
    },
    fixtures: {
      desktop: (context) => createDesktopFixture(surface, context),
    },
  });
}

/**
 * A desktop target launches an app: `bundleId` names an installed one (a
 * bundle id or an app name on macOS, an executable's name on Windows), or
 * `appPath` names a built `.app` bundle or `.exe`. Either extension passes
 * here, since a config loads on any OS; `init` refuses the other OS's.
 */
function validateApp(app: EngineAppDeclaration, { targetName }: EngineAppCheckInfo): void {
  const where = `target "${targetName}"`;
  if (app.url !== undefined) {
    throw new ConfigurationError('INVALID_CONFIG', `${where} declares app.url, but a desktop() target drives an installed app; name it with app.bundleId or app.appPath`);
  }
  if (app.bundleId === undefined && app.appPath === undefined) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `${where} needs app.bundleId or app.appPath: desktop() launches an installed app, such as app: { bundleId: 'com.example.app' } or app: { appPath: 'build/Example.app' }`,
    );
  }
  if (app.appPath !== undefined && !/\.app[/\\]?$/.test(app.appPath) && !/\.exe$/i.test(app.appPath)) {
    throw new ConfigurationError('INVALID_CONFIG', `${where} app.appPath must name a macOS .app bundle or a Windows .exe, got ${JSON.stringify(app.appPath)}`);
  }
  if (app.permissions !== undefined) {
    throw new ConfigurationError('INVALID_CONFIG', `${where} declares app.permissions, which a desktop() target cannot set`);
  }
}

/** This package's published version, read through require resolution. */
function ownVersion(): string {
  try {
    return (createRequire(import.meta.url)('../package.json') as { version: string }).version;
  } catch {
    return 'unknown';
  }
}

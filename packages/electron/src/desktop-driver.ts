import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { EngineError } from '@e2e-dev/core/engine';
import type { Budget } from './budget.ts';
import { unsupported } from './errors.ts';

interface DriverError {
  readonly code: string;
  readonly message: string;
  readonly disposition?: { readonly delivery?: string };
  readonly details?: Readonly<Record<string, unknown>>;
}

type Envelope<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: DriverError };

export interface RawMenuItem {
  readonly title: string;
  readonly enabled: boolean;
  readonly checked: boolean;
  readonly shortcut?: string;
  readonly submenu?: readonly RawMenuItem[];
}

export interface RawMenuLevelItem {
  readonly title: string;
  readonly enabled: boolean;
  readonly hasSubmenu: boolean;
}

export interface DesktopDriver {
  readonly status: () => { readonly accessibility: boolean };
  readonly inputId: () => number;
  readonly cancelInput: (inputId: number) => void;
  readonly menuBar: (pid: number, timeoutMs: number) => Promise<Envelope<readonly RawMenuItem[]>>;
  readonly menuLevel: (options: { pid: number; path: string[]; timeoutMs: number }) => Promise<Envelope<readonly RawMenuLevelItem[]>>;
  readonly menuClick: (options: { pid: number; path: string[]; titles: string[][]; inputId?: number; timeoutMs: number }) => Promise<Envelope<unknown>>;
  readonly press: (options: { pid: number; windowId: string; combo: string; physical: boolean; inputId?: number; timeoutMs: number }) => Promise<Envelope<unknown>>;
}

const PLATFORM_PACKAGES: Readonly<Record<string, string>> = {
  'darwin-arm64': '@e2e-dev/desktop-darwin-arm64',
  'darwin-x64': '@e2e-dev/desktop-darwin-x64',
};

const CALLS = { status: true, inputId: true, cancelInput: true, menuBar: true, menuLevel: true, menuClick: true, press: true } satisfies Record<keyof DesktopDriver, true>;

const ownRequire = createRequire(import.meta.url);

let loaded: DesktopDriver | undefined;

export function desktopDriver(what: string): DesktopDriver {
  if (loaded !== undefined) return loaded;
  const platform = `${process.platform}-${process.arch}`;
  const packageName = PLATFORM_PACKAGES[platform];
  if (packageName === undefined) throw unsupported(`${what} runs on macOS only, through the desktop engine's native driver, which has no build for ${process.platform} on ${process.arch}`);
  const failures: string[] = [];
  for (const specifier of [checkoutBuild(packageName, platform), packageName]) {
    if (specifier === undefined) continue;
    let addon: object;
    try {
      addon = ownRequire(specifier) as object;
    } catch (cause) {
      failures.push(`${specifier}: ${(cause as Error).message.split('\n')[0] ?? ''}`);
      continue;
    }
    if (isDriver(addon)) {
      loaded = addon;
      return loaded;
    }
    failures.push(`${specifier} has no ${missingCalls(addon).join(', ')}: it was built before them, so rebuild it with pnpm --filter @e2e-dev/desktop build:native`);
  }
  throw new EngineError('ENGINE_FAILURE', `${what} needs the desktop engine's native driver; install ${packageName}, which npm installs with @e2e-dev/electron on this platform (${failures.join('; ')})`, { retryable: false });
}

function missingCalls(addon: object): string[] {
  return Object.keys(CALLS).filter((name) => typeof Reflect.get(addon, name) !== 'function');
}

function isDriver(addon: object): addon is DesktopDriver {
  return missingCalls(addon).length === 0;
}

function checkoutBuild(packageName: string, platform: string): string | undefined {
  let directory: string;
  try {
    directory = path.dirname(realpathSync(ownRequire.resolve(`${packageName}/package.json`)));
  } catch {
    return undefined;
  }
  const desktop = path.join(directory, '..', '..');
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(path.join(desktop, 'package.json'), 'utf8'));
  } catch {
    return undefined;
  }
  if (typeof manifest !== 'object' || manifest === null || !('name' in manifest) || manifest.name !== '@e2e-dev/desktop') return undefined;
  const build = path.join(desktop, `desktop.${platform}.node`);
  return existsSync(build) ? build : undefined;
}

export function requireAccessibility(driver: DesktopDriver, what: string): void {
  if (driver.status().accessibility) return;
  throw new EngineError(
    'ENGINE_FAILURE',
    `${what} needs Accessibility permission for the app that starts e2e, such as your terminal: grant it in System Settings > Privacy & Security > Accessibility, then run again`,
    { retryable: false },
  );
}

export async function driverCall<T>(
  driver: DesktopDriver,
  budget: Budget,
  input: boolean,
  start: (call: { readonly inputId?: number; readonly timeoutMs: number }) => Promise<Envelope<T>>,
): Promise<T> {
  const inputId = input ? driver.inputId() : undefined;
  const cancel = (): void => {
    if (inputId !== undefined) driver.cancelInput(inputId);
  };
  const { signal } = budget.call;
  signal.addEventListener('abort', cancel, { once: true });
  let outcome: Envelope<T>;
  try {
    const call = { ...(inputId === undefined ? {} : { inputId }), timeoutMs: Math.max(1, budget.deadline.remaining()) };
    outcome = await (input ? budget.sendUnlessRefused(() => start(call), (answer) => !answer.ok && answer.error.disposition?.delivery === 'not_delivered') : start(call));
  } finally {
    signal.removeEventListener('abort', cancel);
  }
  if (outcome.ok) return outcome.data;
  throw driverError(outcome.error, budget.label, input);
}

const UNSUPPORTED_CODES = new Set(['ACTION_NOT_SUPPORTED', 'POLICY_DENIED']);

function backgroundRefusal(menuItem: unknown): string {
  const item = Array.isArray(menuItem) && menuItem.every((title) => typeof title === 'string') ? `"${menuItem.join(' › ')}"` : 'of the shortcut';
  return `the menu item ${item} is disabled while the app is in the background, so the key would do nothing; nothing was sent. Bring the app to the front, as app.evaluate(({ app }) => app.focus({ steal: true })) does, and press again`;
}

function driverError(error: DriverError, label: string, input: boolean): EngineError {
  const text = `${label}: ${error.message}`;
  if (input && error.disposition?.delivery !== 'not_delivered') return new EngineError('ACTION_MAY_HAVE_COMMITTED', `${text} (the input may have reached the app)`, { retryable: false });
  if (UNSUPPORTED_CODES.has(error.code)) return new EngineError('UNSUPPORTED_CAPABILITY', text, { retryable: false });
  if (error.code === 'TIMEOUT' && !input) return new EngineError('OPERATION_TIMEOUT', text, { retryable: false });
  if (error.code === 'PERM_DENIED') return new EngineError('ENGINE_FAILURE', `${text}. Grant Accessibility to the app that starts e2e, such as your terminal, then run again`, { retryable: false });
  if (error.code === 'APP_NOT_FOUND') return new EngineError('INVALID_STATE', `${label}: the app quit (${error.message})`, { retryable: false });
  if (error.code === 'INTERNAL') return new EngineError('ENGINE_FAILURE', text, { retryable: false });
  if (error.details?.['cause'] === 'menu_item_disabled_in_background') return new EngineError('NOT_ACTIONABLE', `${label}: ${backgroundRefusal(error.details['menuItem'])}`, { retryable: false });
  if (error.code === 'WINDOW_NOT_FOUND') return new EngineError('NOT_ACTIONABLE', `${text}: the window is not on screen, and a native key goes to a shown window`, { retryable: false });
  return new EngineError('NOT_ACTIONABLE', text, { retryable: false });
}

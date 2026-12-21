import type { Browser, BrowserType, ConnectOverCDPOptions } from 'playwright-core';
import { EngineError } from '@e2e-dev/core/engine';
import { SELECTOR_ENGINES } from './selector-engines.ts';
import { message } from './support.ts';

const loadPlaywright = () => import('playwright-core');

/** Every browser the engine launches, in the order the CLI lists them. */
export const BROWSER_NAMES = ['chromium', 'firefox', 'webkit'] as const;

export type BrowserName = (typeof BROWSER_NAMES)[number];

/** A CDP connection endpoint and its handshake headers, resolved together. */
export interface CdpTarget {
  readonly endpoint: string;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export interface BrowserLaunchOptions {
  readonly args?: readonly string[];
  readonly preferences?: Readonly<Record<string, string | number | boolean>>;
}

export function isBrowserName(name: string): name is BrowserName {
  return (BROWSER_NAMES as readonly string[]).includes(name);
}

const RUNNER_OWNS_SIGNALS = { handleSIGINT: false, handleSIGTERM: false } as const;

export function defaultChromiumSandbox(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'linux';
}

export interface BrowserAcquireOptions {
  readonly name: BrowserName;
  readonly headed: boolean;
  readonly timeoutMs: number;
  readonly chromiumSandbox: boolean;
  readonly launch?: BrowserLaunchOptions | undefined;
  readonly connect?: (() => Promise<Browser>) | undefined;
}

export class BrowserConnection {
  private pending: Promise<Browser> | undefined;
  private disposed = false;

  async acquire(options: BrowserAcquireOptions): Promise<Browser> {
    const { connect } = options;
    if (this.disposed) throw closed();
    const cached = this.pending;
    if (cached !== undefined) {
      const browser = await cached.catch(() => null);
      if (this.disposed) throw closed();
      if (browser !== null && browser.isConnected()) return browser;
      if (this.pending !== cached) return this.acquire(options);
      this.pending = undefined;
    }
    const launching = registerSelectorEngines().then(() =>
      connect !== undefined ? connect() : this.launchLocal(options),
    );
    this.pending = launching;
    try {
      const browser = await launching;
      if (this.disposed) throw closed();
      return browser;
    } catch (cause) {
      if (this.pending === launching) this.pending = undefined;
      throw cause;
    }
  }

  private async launchLocal(options: BrowserAcquireOptions): Promise<Browser> {
    const { name, headed, timeoutMs, chromiumSandbox, launch } = options;
    const type = await browserType(name);
    try {
      return await type.launch({
        headless: !headed,
        timeout: timeoutMs,
        ...(launch?.args === undefined ? {} : { args: [...launch.args] }),
        ...(launch?.preferences === undefined ? {} : { firefoxUserPrefs: { ...launch.preferences } }),
        ...RUNNER_OWNS_SIGNALS,
        ...(name === 'chromium' ? { chromiumSandbox } : {}),
      });
    } catch (cause) {
      if (name === 'chromium' && chromiumSandbox && message(cause).includes('Chromium sandboxing failed!')) {
        throw new EngineError(
          'ENGINE_FAILURE',
          'Chromium failed to launch because its sandbox cannot start on this host. Pass web({ chromiumSandbox: false }) to launch without the sandbox.',
          { retryable: false },
        );
      }
      throw cause;
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const pending = this.pending;
    this.pending = undefined;
    const browser = await pending?.catch(() => undefined);
    await browser?.close();
  }
}

function closed(): EngineError {
  return new EngineError('INVALID_STATE', 'the worker closed its browser', { retryable: false });
}

export async function browserType(name: BrowserName): Promise<BrowserType> {
  const { chromium, firefox, webkit } = await loadPlaywright();
  if (name === 'firefox') return firefox;
  if (name === 'webkit') return webkit;
  return chromium;
}

export async function connectCdp({ endpoint, headers }: CdpTarget, timeoutMs: number): Promise<Browser> {
  await registerSelectorEngines();
  const { chromium } = await loadPlaywright();
  const options: ConnectOverCDPOptions = { timeout: timeoutMs };
  if (headers !== undefined) options.headers = { ...headers };
  try {
    return await chromium.connectOverCDP(endpoint, options);
  } catch (cause) {
    if (headers === undefined) throw cause;
    const error = new Error('CDP connection failed; check the endpoint, handshake headers, and connection timeout');
    if (cause instanceof Error) error.name = cause.name;
    throw error;
  }
}

let selectorEngines: Promise<void> | undefined;

function registerSelectorEngines(): Promise<void> {
  selectorEngines ??= loadPlaywright()
    .then(({ selectors }) =>
      Promise.all(
        SELECTOR_ENGINES.map(({ name, source }) =>
          // oxlint-disable-next-line typescript/no-implied-eval -- the source is a built-in selector factory Playwright serializes into the page
          selectors.register(name, (new Function(`return ${source};`) as () => () => unknown)()),
        ),
      ),
    )
    .then(() => undefined);
  return selectorEngines;
}

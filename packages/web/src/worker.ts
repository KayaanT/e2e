import type { Browser } from 'playwright-core';
import {
  EngineError,
  raceAbort,
  type EngineApp,
  type EngineDisposeOptions,
  type EngineDoctorCheck,
  type EngineDoctorOptions,
  type EngineLaunchOptions,
  type EngineProvisionOptions,
  type EngineProvisionResult,
  type EngineStartOptions,
  type EngineRuntime,
  type ViewportSize,
} from '@e2e-dev/core/engine';
import { obj } from './objects.ts';
import { BrowserConnection, connectCdp, defaultChromiumSandbox, type BrowserLaunchOptions, type BrowserName } from './browser-connection.ts';
import type { CdpEndpointResolver } from './cdp-recovery.ts';
import { missingLibrariesMessage } from './host-libraries.ts';
import { ConfiguredInitScripts } from './init-scripts.ts';
import { browserCheck, ensureBrowsersInstalled, missingBrowserLibraries } from './install.ts';
import type { WebMedia } from './media.ts';
import { contextSettings, isPersistent, type WebConnectOptions, type WebLaunchOptions, type WebOptions, type WebScreencastOptions } from './options.ts';
import { credentialOrigins, lowercaseNames } from './protected-app.ts';
import { prepareLeases, WorkerLeases, type BrowserLease, type BrowserProvider, type WebResource } from './provider.ts';
import { PlaywrightSurface } from './surface.ts';
import { cancelled, DEFAULT_VIEWPORT, isClassified, message, translatePwError } from './support.ts';
import type { WebExtension } from './fixtures.ts';
import { webmcpLaunch } from './webmcp.ts';

const BROWSER_LAUNCH_TIMEOUT_MS = 60_000;

const DEFAULT_TEST_ID_ATTRIBUTE = 'data-testid';

export interface WebSettings {
  readonly browserName: BrowserName;
  readonly dedicatedProcess: boolean;
  readonly provider: BrowserProvider | undefined;
  readonly connect: WebConnectOptions | undefined;
  readonly chromiumSandbox: boolean;
  readonly launch: BrowserLaunchOptions;
  readonly viewport: ViewportSize | null;
  readonly deviceScaleFactor: number | undefined;
  readonly screencast: WebScreencastOptions;
  readonly headers: Readonly<Record<string, string>> | undefined;
  readonly credentialOrigins: readonly string[] | undefined;
  readonly testIdAttribute: string;
  readonly touchscreen: boolean;
  readonly userAgent: string | undefined;
  readonly locale: string | undefined;
  readonly timezoneId: string | undefined;
  readonly media: WebMedia;
  readonly initScripts: NonNullable<WebOptions['initScripts']>;
}

export function webSettings(options: WebOptions, provider: BrowserProvider | undefined): WebSettings {
  const browserName = typeof options.browser === 'string' ? options.browser : 'chromium';
  const { dedicatedProcess = false, viewport = provider?.fixedViewport === true ? null : DEFAULT_VIEWPORT } = options;
  return {
    browserName,
    dedicatedProcess,
    provider,
    connect: options.connect,
    chromiumSandbox: options.chromiumSandbox ?? defaultChromiumSandbox(),
    launch: options.webMcp === true ? webmcpLaunch(browserName) : {},
    viewport,
    deviceScaleFactor: options.deviceScaleFactor,
    screencast: options.screencast ?? {},
    headers: options.headers === undefined ? undefined : lowercaseNames(options.headers),
    credentialOrigins: options.credentialOrigins,
    testIdAttribute: options.testIdAttribute ?? DEFAULT_TEST_ID_ATTRIBUTE,
    touchscreen: options.touchscreen ?? false,
    userAgent: options.userAgent,
    locale: options.locale,
    timezoneId: options.timezoneId,
    media: obj({ colorScheme: options.colorScheme, reducedMotion: options.reducedMotion }),
    initScripts: options.initScripts ?? [],
  };
}

export async function prepareWeb(settings: WebSettings, options: EngineProvisionOptions): Promise<EngineProvisionResult<WebResource>> {
  contextSettings(settings, options.overrides);
  await new ConfiguredInitScripts(settings.initScripts).load(options.projectRoot);
  if (settings.provider !== undefined) return prepareLeases(settings.provider, options);
  if (settings.connect === undefined) {
    await ensureBrowsersInstalled([settings.browserName], { env: process.env, signal: options.signal, log: (line) => options.onEvent({ type: 'notice', message: line }), headed: options.headed });
  }
  return {};
}

export async function doctorWeb(settings: WebSettings, options: EngineDoctorOptions): Promise<readonly EngineDoctorCheck[]> {
  const scripts = await new ConfiguredInitScripts(settings.initScripts).doctor(options.projectRoot);
  if (settings.provider !== undefined) return [...scripts, { id: 'browser', status: 'skip', message: `browsers come from the "${settings.provider.name}" provider` }];
  if (settings.connect !== undefined) return [...scripts, { id: 'browser', status: 'skip', message: 'the browser is attached over CDP' }];
  return [...scripts, ...(await browserCheck(settings.browserName, process.env, options.headed))];
}

export interface PersistentBinding {
  readonly provision: CdpEndpointResolver;
  readonly reconnect: CdpEndpointResolver;
  readonly usedContexts?: Set<string>;
  readonly lease?: BrowserLease;
}

export class WebWorker implements EngineRuntime<WebExtension, WebLaunchOptions> {
  readonly app: EngineApp;
  readonly projectRoot: string;
  readonly headed: boolean;
  readonly credentialScope: ReadonlySet<string>;
  readonly leases: WorkerLeases | undefined;
  private readonly connection = new BrowserConnection();
  private readonly initScripts: ConfiguredInitScripts;
  private readonly usedContexts = new Set<string>();
  private readonly handles = new Set<PlaywrightSurface>();
  private readonly members = new Set<PlaywrightSurface>();
  private disposed = false;

  private constructor(readonly settings: WebSettings, options: EngineStartOptions<unknown>) {
    this.app = options.app;
    this.projectRoot = options.projectRoot;
    this.headed = options.headed;
    this.credentialScope = credentialOrigins(options.app.origin, settings.credentialOrigins);
    this.initScripts = new ConfiguredInitScripts(settings.initScripts);
    this.leases = settings.provider === undefined ? undefined : new WorkerLeases(settings.provider, options.resource, (line) => options.onEvent({ type: 'notice', message: line }));
  }

  static async start(settings: WebSettings, options: EngineStartOptions<unknown>): Promise<WebWorker> {
    const worker = new WebWorker(settings, options);
    const settled = await Promise.allSettled([
      worker.initScripts.load(options.projectRoot),
      isPersistent(settings) || contextSettings(settings, options.overrides).dedicatedProcess ? undefined : worker.acquireBrowser(options.signal),
    ]);
    const failed = settled.find((outcome) => outcome.status === 'rejected');
    if (failed !== undefined) {
      await raceAbort(worker.dispose({ signal: AbortSignal.timeout(BROWSER_LAUNCH_TIMEOUT_MS) }), options.signal, 'closing the browser').catch(() => undefined);
      throw failed.reason;
    }
    return worker;
  }

  configuredInitScripts(): string[] {
    return this.initScripts.forAttempt();
  }

  async launch(options: EngineLaunchOptions<WebLaunchOptions>): Promise<PlaywrightSurface> {
    if (this.disposed) throw new EngineError('INVALID_STATE', 'the worker was disposed', { retryable: false });
    const handle = await PlaywrightSurface.open(this, options);
    if (this.disposed) {
      await handle.dispose({ signal: AbortSignal.timeout(BROWSER_LAUNCH_TIMEOUT_MS) }).catch(() => undefined);
      throw new EngineError('INVALID_STATE', 'the worker was disposed while a handle opened', { retryable: false });
    }
    this.handles.add(handle);
    return handle;
  }

  begin(handle: PlaywrightSurface): void {
    if (this.settings.connect?.reconnectEndpoint !== undefined && this.members.size > 0) {
      throw new EngineError(
        'UNSUPPORTED_CAPABILITY',
        'web({ connect: { reconnectEndpoint } }) drives one persistent browser per worker, and a handle is already open on it: close it before opening another context',
        { retryable: false },
      );
    }
    this.members.add(handle);
  }

  forget(handle: PlaywrightSurface): void {
    this.members.delete(handle);
    this.handles.delete(handle);
  }

  shares(handle: PlaywrightSurface): boolean {
    const [first] = this.members;
    return first !== undefined && first !== handle;
  }

  async dispose(options: EngineDisposeOptions): Promise<void> {
    this.disposed = true;
    const tasks = [
      ...[...this.handles].map((handle) => () => handle.dispose({ signal: options.signal })),
      () => raceAbort(this.connection.dispose(), options.signal, 'closing the browser'),
      async () => this.leases?.dispose(options),
    ];
    let failure: { cause: unknown } | undefined;
    for (const task of tasks) {
      try {
        await task();
      } catch (cause) {
        failure ??= { cause };
      }
    }
    this.handles.clear();
    if (failure !== undefined) throw translatePwError(failure.cause, 'dispose');
  }

  async acquireBrowser(signal: AbortSignal, connection = this.connection): Promise<Browser> {
    const { settings } = this;
    const verb = settings.connect === undefined && this.leases === undefined ? 'launch' : 'connect';
    if (signal.aborted) throw cancelled(`browser ${verb} cancelled`);
    try {
      return await raceAbort(
        connection.acquire({
          name: settings.browserName,
          headed: this.headed,
          timeoutMs: BROWSER_LAUNCH_TIMEOUT_MS,
          chromiumSandbox: settings.chromiumSandbox,
          launch: settings.launch,
          connect: this.connector(signal),
        }),
        signal,
        `browser ${verb}`,
      );
    } catch (cause) {
      if (isClassified(cause)) throw cause;
      const missing = verb === 'launch' ? await missingBrowserLibraries(settings.browserName, process.env, this.headed, { signal }) : [];
      const reason = missing.length > 0 ? `${missingLibrariesMessage(settings.browserName, missing)}\nlaunch error: ${message(cause)}` : message(cause);
      throw new EngineError('ENGINE_FAILURE', `browser ${verb} failed: ${reason}`, { retryable: false, cause });
    }
  }

  private connector(signal: AbortSignal): (() => Promise<Browser>) | undefined {
    const source = this.endpointSource();
    if (source === undefined) return undefined;
    return async () => {
      const resolved = await source.resolve(signal);
      const target = typeof resolved === 'string' ? { endpoint: resolved } : resolved;
      if (signal.aborted) throw cancelled('browser connect cancelled');
      if (typeof target?.endpoint !== 'string' || target.endpoint.trim() === '') {
        throw new EngineError('ENGINE_FAILURE', `${source.name} resolved to an empty CDP endpoint`, { retryable: false });
      }
      const browser = await connectCdp(target, BROWSER_LAUNCH_TIMEOUT_MS);
      if (signal.aborted) {
        await browser.close().catch(() => undefined);
        throw cancelled('browser connect cancelled');
      }
      return browser;
    };
  }

  private endpointSource(): { readonly name: string; readonly resolve: CdpEndpointResolver } | undefined {
    const { connect } = this.settings;
    if (connect !== undefined) return { name: 'connect.cdpEndpoint', resolve: connect.cdpEndpoint };
    const leases = this.leases;
    if (leases === undefined) return undefined;
    return { name: 'the browser provider', resolve: (signal) => leases.endpoint(signal) };
  }

  async persistentBinding(attemptId: string, signal: AbortSignal, log?: (line: string) => void): Promise<PersistentBinding | undefined> {
    const { connect } = this.settings;
    if (connect?.reconnectEndpoint !== undefined) {
      return { provision: connect.cdpEndpoint, reconnect: connect.reconnectEndpoint, usedContexts: this.usedContexts };
    }
    const leases = this.leases;
    if (leases?.scope !== 'attempt') return undefined;
    const lease = await leases.leaseFor(attemptId, signal, log);
    return {
      provision: (provisionSignal) => leases.cdpTarget(lease, provisionSignal, lease.cdpEndpoint, log, attemptId),
      reconnect: (reconnectSignal) => leases.cdpTarget(lease, reconnectSignal, lease.reconnectEndpoint ?? lease.cdpEndpoint, log, attemptId),
      lease,
    };
  }
}

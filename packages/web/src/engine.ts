import type { BrowserContext, Page } from 'playwright-core';
import { ConfigurationError, rejectUnknownKeys, type Engine } from '@e2e-dev/core/engine';
import { chromiumEngine } from './chromium/engine.ts';
import { defineWebEngine } from './definition.ts';
import type { WebExtension } from './fixtures.ts';
import { isPlainObject, validateContextOptions, validatePixelSize, type WebLaunchOptions, type WebOptions } from './options.ts';
import { asBrowserProvider, type BrowserProvider, type WebResource } from './provider.ts';
import { PLAYWRIGHT_SURFACE, PlaywrightSurface } from './surface.ts';
import { validateInitScripts } from './init-scripts.ts';
import { MEDIA_KEYS, mediaProblem } from './media.ts';
import { FIELD_VALUE_CONTROL, headerProblem, originProblem } from './protected-app.ts';
import { BROWSER_NAMES, isBrowserName } from './browser-connection.ts';
import { WebWorker, webSettings, type WebSettings } from './worker.ts';

/**
 * The live browser objects behind a `web()` context, for code that drives
 * the page with its own Playwright tooling. Both accessors read the context
 * when they are called: the page exists from the first `screen.navigate()` or
 * `app.open()`. Either throws `INVALID_STATE` when the context has closed.
 * The harness remains the notary for what it witnesses; a caller here acts
 * out of band.
 */
export interface PlaywrightLiveSurface {
  readonly page: () => Page;
  readonly context: () => BrowserContext;
}

/**
 * The live Playwright surface bound to a `web()` context or an open web
 * handle. Passing the engine itself is an error. Other unbound values
 * return `undefined`.
 */
export function surfaceOf(context: unknown): PlaywrightLiveSurface | undefined {
  const surface = boundSurface(context);
  if (surface) return { page: () => surface.requirePage(), context: () => surface.requireContext() };
  if (!isPlainObject(context) || !('name' in context) || context.name !== 'web') return undefined;
  if ('platform' in context && context.platform === 'web' && 'start' in context && typeof context.start === 'function') {
    throw new ConfigurationError('INVALID_CONFIG', 'Use surfaceOf(context) instead of surfaceOf(engine). One web() engine can serve multiple contexts.');
  }
  return undefined;
}

function boundSurface(value: unknown): PlaywrightSurface | undefined {
  if (value instanceof PlaywrightSurface) return value;
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, PLAYWRIGHT_SURFACE)) return undefined;
  const surface = (value as { readonly [PLAYWRIGHT_SURFACE]?: unknown })[PLAYWRIGHT_SURFACE];
  return surface instanceof PlaywrightSurface ? surface : undefined;
}

/**
 * The handle `web()` returns. Declared here so a config's inferred type
 * names this package: a project sees `@e2e-dev/core` only through its
 * dependencies, and TypeScript cannot write that path in a declaration.
 */
export interface WebEngine extends Engine<WebResource, 'web', WebExtension, WebLaunchOptions> {}

/**
 * Creates a browser engine with a fresh browser context per launch:
 * Chromium driven over the DevTools protocol, Firefox and WebKit through
 * Playwright.
 */
export function web(options: WebOptions = {}): WebEngine {
  const settings = resolveWebSettings(options);
  switch (settings.browserName) {
    case 'chromium':
      return chromiumEngine(settings);
    case 'firefox':
    case 'webkit':
      return playwrightEngine(settings);
  }
}

function playwrightEngine(settings: WebSettings): WebEngine {
  return defineWebEngine(settings, (startOptions) => WebWorker.start(settings, startOptions));
}

function resolveWebSettings(options: WebOptions): WebSettings {
  if ('allowedOrigins' in options) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      'web({ allowedOrigins }) is gone: navigation and secret fills are not gated by origin; remove the option',
    );
  }
  if ('video' in options) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      "web({ video }) was renamed web({ screencast }): it takes { size?, quality? } for the page screencast; which attempts record is the video mode on the config or a target",
    );
  }
  if ('basicAuth' in options) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      "web({ basicAuth }) moved to the target's app: app: { url, basicAuth: { username, password } }",
    );
  }
  rejectUnknownKeys('web()', options, WEB_OPTION_KEYS);
  const provider = resolveBrowser(options.browser);
  if (provider !== undefined && options.connect !== undefined) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `web({ browser, connect }) names two browser sources; browser provider "${provider.name}" leases its own browsers, so remove connect`,
    );
  }
  if (options.connect !== undefined) validateConnect(options.connect);
  if (options.connect !== undefined && typeof options.browser === 'string' && options.browser !== 'chromium') {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `web({ connect }) requires the chromium browser; CDP attach is chromium-only, got "${options.browser}"`,
    );
  }
  if (options.touchscreen === true && typeof options.browser === 'string' && options.browser !== 'chromium') {
    throw new ConfigurationError(
      'UNSUPPORTED_CAPABILITY',
      `web({ touchscreen: true }) is only supported on Chromium, got "${options.browser}". Use browser: 'chromium'`,
    );
  }
  if (options.headers !== undefined) validateHeaders(options.headers);
  if (options.credentialOrigins !== undefined) validateCredentialOrigins(options.credentialOrigins);
  if (options.testIdAttribute !== undefined) validateTestIdAttribute(options.testIdAttribute);
  if (options.chromiumSandbox !== undefined) validateChromiumSandbox(options.chromiumSandbox);
  if (options.touchscreen !== undefined && typeof options.touchscreen !== 'boolean') {
    throw new ConfigurationError('INVALID_CONFIG', `web({ touchscreen }) must be a boolean, got ${kindOf(options.touchscreen)}`);
  }
  if (options.userAgent !== undefined) validateUserAgent(options.userAgent, options.headers);
  validateMedia(options);
  if (options.initScripts !== undefined) validateInitScripts(options.initScripts);
  if (options.deviceScaleFactor !== undefined) validateDeviceScaleFactor(options);
  if (options.screencast !== undefined) validateScreencast(options.screencast);
  if (options.webMcp !== undefined) validateWebMcp(options, provider);
  const settings = webSettings(options, provider);
  validateContextOptions(settings);
  return settings;
}

const WEB_OPTION_KEYS: readonly string[] = Object.keys({
  browser: true,
  dedicatedProcess: true,
  chromiumSandbox: true,
  viewport: true,
  deviceScaleFactor: true,
  screencast: true,
  connect: true,
  headers: true,
  credentialOrigins: true,
  testIdAttribute: true,
  touchscreen: true,
  userAgent: true,
  locale: true,
  timezoneId: true,
  colorScheme: true,
  reducedMotion: true,
  initScripts: true,
  webMcp: true,
} satisfies Record<keyof WebOptions, true>);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function kindOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  const type = typeof value;
  return type === 'object' ? 'an object' : `a ${type}`;
}

function validateConnect(connect: unknown): void {
  if (!isRecord(connect)) {
    throw new ConfigurationError('INVALID_CONFIG', `web({ connect }) must be a plain object: { cdpEndpoint, reconnectEndpoint? }, got ${kindOf(connect)}`);
  }
  rejectUnknownKeys('web({ connect })', connect, ['cdpEndpoint', 'reconnectEndpoint']);
  const { cdpEndpoint, reconnectEndpoint } = connect;
  if (cdpEndpoint === undefined) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `web({ connect }) requires cdpEndpoint, the resolver that provisions the browser: (signal) => url${
        reconnectEndpoint === undefined ? '' : '; reconnectEndpoint only reconnects to the browser cdpEndpoint provisioned'
      }`,
    );
  }
  if (typeof cdpEndpoint !== 'function') {
    throw new ConfigurationError('INVALID_CONFIG', `web({ connect: { cdpEndpoint } }) must be a resolver function (signal) => url, got ${kindOf(cdpEndpoint)}`);
  }
  if (reconnectEndpoint !== undefined && typeof reconnectEndpoint !== 'function') {
    throw new ConfigurationError('INVALID_CONFIG', `web({ connect: { reconnectEndpoint } }) must be a resolver function (signal) => url, got ${kindOf(reconnectEndpoint)}`);
  }
}

function validateHeaders(headers: unknown): void {
  if (!isRecord(headers)) {
    throw new ConfigurationError('INVALID_CONFIG', 'web({ headers }) must be an object of header name to value');
  }
  for (const [name, value] of Object.entries(headers)) {
    const problem = headerProblem(name, value);
    if (problem !== undefined) throw new ConfigurationError('INVALID_CONFIG', `web({ headers }) ${problem}`);
  }
}

function validateCredentialOrigins(credentialOrigins: unknown): void {
  if (!Array.isArray(credentialOrigins)) {
    throw new ConfigurationError('INVALID_CONFIG', 'web({ credentialOrigins }) must be an array of origins such as "https://preview.example.com"');
  }
  for (const [index, origin] of credentialOrigins.entries()) {
    const problem = originProblem(origin);
    if (problem !== undefined) throw new ConfigurationError('INVALID_CONFIG', `web({ credentialOrigins })[${index}] ${problem}`);
  }
}

function validateUserAgent(userAgent: unknown, headers: Readonly<Record<string, string>> | undefined): void {
  if (typeof userAgent !== 'string' || userAgent === '') {
    throw new ConfigurationError('INVALID_CONFIG', 'web({ userAgent }) must be a non-empty string');
  }
  if (FIELD_VALUE_CONTROL.test(userAgent)) {
    throw new ConfigurationError('INVALID_CONFIG', 'web({ userAgent }) must not contain a control character');
  }
  if (headers !== undefined && Object.keys(headers).some((name) => name.toLowerCase() === 'user-agent')) {
    throw new ConfigurationError('INVALID_CONFIG', 'web({ userAgent }) and a user-agent header in web({ headers }) conflict; set userAgent only');
  }
}

function validateWebMcp(options: WebOptions, provider: BrowserProvider | undefined): void {
  if (typeof options.webMcp !== 'boolean') {
    throw new ConfigurationError('INVALID_CONFIG', `web({ webMcp }) must be true or false, got ${JSON.stringify(options.webMcp)}`);
  }
  if (!options.webMcp) return;
  if (provider !== undefined || options.connect !== undefined) {
    const elsewhere = provider !== undefined ? `browser provider "${provider.name}"` : 'connect';
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `web({ webMcp }) is a launch setting, and with ${elsewhere} the engine does not launch the browser; start that browser with --enable-features=WebMCP and remove webMcp`,
    );
  }
  if (options.browser === 'webkit') {
    throw new ConfigurationError('INVALID_CONFIG', 'web({ webMcp }) requires the chromium or firefox browser; WebKit does not implement WebMCP');
  }
}

function validateMedia(options: WebOptions): void {
  for (const key of MEDIA_KEYS) {
    const problem = mediaProblem((name) => `web({ ${name} })`, key, options[key]);
    if (problem !== undefined) throw new ConfigurationError('INVALID_CONFIG', problem);
  }
}

const ATTRIBUTE_NAME = /^[A-Za-z_:][A-Za-z0-9_:.-]*$/;

function resolveBrowser(browser: unknown): BrowserProvider | undefined {
  if (browser === undefined || (typeof browser === 'string' && isBrowserName(browser))) return undefined;
  if (isRecord(browser)) return asBrowserProvider(browser);
  throw new ConfigurationError(
    'INVALID_CONFIG',
    `web({ browser }) must be one of ${BROWSER_NAMES.join(', ')}, or a browser provider, got ${typeof browser === 'string' ? JSON.stringify(browser) : kindOf(browser)}`,
  );
}

function validateDeviceScaleFactor(options: WebOptions): void {
  const factor: unknown = options.deviceScaleFactor;
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) {
    throw new ConfigurationError('INVALID_CONFIG', 'web({ deviceScaleFactor }) must be a number above 0');
  }
}

function validateScreencast(screencast: unknown): void {
  if (!isPlainObject(screencast)) {
    throw new ConfigurationError('INVALID_CONFIG', 'web({ screencast }) must be a plain object: { size?, quality? }');
  }
  for (const key of Object.keys(screencast)) {
    if (key !== 'size' && key !== 'quality') {
      throw new ConfigurationError('INVALID_CONFIG', `web({ screencast }) has unknown key "${key}"; it is { size?, quality? }, and which attempts record is the config's video`);
    }
  }
  const { size, quality } = screencast as { size?: unknown; quality?: unknown };
  if (size !== undefined) validatePixelSize('web({ screencast: { size } })', size);
  if (quality !== undefined && (!Number.isInteger(quality) || (quality as number) < 0 || (quality as number) > 100)) {
    throw new ConfigurationError('INVALID_CONFIG', 'web({ screencast: { quality } }) must be an integer from 0 through 100');
  }
}

function validateTestIdAttribute(attribute: unknown): void {
  if (typeof attribute !== 'string' || !ATTRIBUTE_NAME.test(attribute)) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `web({ testIdAttribute }) must be an attribute name such as "data-testid", got ${JSON.stringify(attribute)}`,
    );
  }
}

function validateChromiumSandbox(chromiumSandbox: unknown): void {
  if (typeof chromiumSandbox !== 'boolean') {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `web({ chromiumSandbox }) must be a boolean, got ${JSON.stringify(chromiumSandbox)}`,
    );
  }
}

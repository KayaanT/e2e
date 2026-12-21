import {
  ConfigurationError,
  defineEngine,
  rejectUnknownKeys,
  type Engine,
  type EngineAppDeclaration,
  type EngineStartOptions,
  type EngineValidateOptions,
  type EngineRuntime,
} from '@e2e-dev/core/engine';
import { createRequire } from 'node:module';
import type { WebExtension } from './fixtures.ts';
import { contextSettings, persistentMode, type WebLaunchOptions } from './options.ts';
import type { WebResource } from './provider.ts';
import { validatePermissions } from './permissions.ts';
import { DEFAULT_VIEWPORT } from './support.ts';
import { doctorWeb, prepareWeb, type WebSettings } from './worker.ts';

const NATIVE_APP_KEYS = ['bundleId', 'appPath', 'launchArguments', 'linkBase'] as const;

const WEB_APP_KEYS = ['url', 'basicAuth', 'identity', 'environment', 'permissions'] as const;

export function defineWebEngine(
  settings: WebSettings,
  start: (options: EngineStartOptions<WebResource>) => Promise<EngineRuntime<WebExtension, WebLaunchOptions>>,
): Engine<WebResource, 'web', WebExtension, WebLaunchOptions> {
  const mode = persistentMode(settings);
  return defineEngine<WebResource, 'web', WebExtension, WebLaunchOptions>({
    name: 'web',
    version: ownVersion(),
    platform: 'web',
    validate: (app, validateOptions) => {
      contextSettings(settings, validateOptions.overrides);
      validateApp(app, validateOptions, settings, mode);
    },
    replayProfile: (overrides) => {
      const { viewport, locale, timezoneId } = contextSettings(settings, overrides);
      const defaultSize = viewport?.width === DEFAULT_VIEWPORT.width && viewport.height === DEFAULT_VIEWPORT.height;
      const defaultBrowser = settings.browserName === 'chromium' && !settings.touchscreen;
      if (defaultBrowser && defaultSize && locale === undefined && timezoneId === undefined) return undefined;
      return {
        browser: settings.browserName,
        viewport,
        locale,
        timezoneId,
        ...(settings.touchscreen ? { touchscreen: true } : {}),
      };
    },
    provision: (prepareOptions) => prepareWeb(settings, prepareOptions),
    doctor: (doctorOptions) => doctorWeb(settings, doctorOptions),
    start,
  });
}

function validateApp(app: EngineAppDeclaration, { fileApp }: EngineValidateOptions, settings: WebSettings, persistent: string | undefined): void {
  for (const key of NATIVE_APP_KEYS) {
    if (app[key] !== undefined) {
      throw new ConfigurationError('INVALID_CONFIG', `declares app.${key}, which describes an installed device app; a web() target opens app.url`);
    }
  }
  rejectUnknownKeys('app', app, WEB_APP_KEYS);
  if (app.url === undefined) {
    throw new ConfigurationError('INVALID_CONFIG', "needs app.url: web() opens the app at a URL, such as app: { url: 'http://localhost:3000' }");
  }
  if (fileApp === true) validateFileApp(settings);
  if (settings.credentialOrigins !== undefined && settings.headers === undefined && app.basicAuth === undefined) {
    throw new ConfigurationError('INVALID_CONFIG', "web({ credentialOrigins }) requires web({ headers }) or the app's basicAuth: it lists more origins that receive them");
  }
  if (persistent !== undefined && app.basicAuth !== undefined) {
    throw new ConfigurationError('INVALID_CONFIG', `${persistent} uses a persistent context; app.basicAuth requires a newly created context`);
  }
  validatePermissions(settings.browserName, app['permissions']);
}

function validateFileApp(settings: WebSettings): void {
  const where = 'opens a file app.url';
  if (settings.provider !== undefined) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `${where}, which browser provider "${settings.provider.name}" cannot read: its browsers run on another machine; serve the app over http(s), or launch the browser locally`,
    );
  }
  if (settings.connect !== undefined) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `${where}, and web({ connect }) attaches to a browser that may run on another machine, with another disk; serve the app over http(s), or let the engine launch the browser`,
    );
  }
  if (settings.headers !== undefined) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `${where}, and web({ headers }) always goes to the app's origin, which a file does not have; remove the option, or serve the app over http(s)`,
    );
  }
}

function ownVersion(): string {
  try {
    return (createRequire(import.meta.url)('../package.json') as { version: string }).version;
  } catch {
    return 'unknown';
  }
}

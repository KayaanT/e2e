import path from 'node:path';
import { ConfigurationError, rejectUnknownKeys, type EngineAppDeclaration, type EngineValidateOptions, type EngineValidateResult } from '@e2e-dev/core/engine';
import { appleUserDefaults, checkLaunchArguments, isArgumentList, type ResolvedLaunchArguments } from './launch-arguments.ts';
import type { DesktopPlatform } from './options.ts';

export interface DesktopApp {
  readonly bundleId?: string;
  readonly appPath?: string;
  readonly launchArguments?: ResolvedLaunchArguments;
}

const APP_KEYS: readonly string[] = ['url', 'basicAuth', 'linkBase', 'identity', 'environment', 'bundleId', 'appPath', 'launchArguments', 'permissions'];

export function validateDesktopApp(app: EngineAppDeclaration, { fileApp }: EngineValidateOptions, platform: DesktopPlatform): EngineValidateResult {
  if (fileApp === true) {
    throw new ConfigurationError('INVALID_CONFIG', 'app.url names a file, but a desktop() target drives an installed app; name it with app.bundleId or app.appPath');
  }
  if (app.url !== undefined) {
    throw new ConfigurationError('INVALID_CONFIG', 'app.url is declared, but a desktop() target drives an installed app; name it with app.bundleId or app.appPath');
  }
  rejectUnknownKeys('app', app, APP_KEYS);
  if (app['linkBase'] !== undefined) {
    throw new ConfigurationError('INVALID_CONFIG', 'app.linkBase is declared, but a desktop() target opens no links; app.open() launches the app');
  }
  if (app['permissions'] !== undefined) {
    throw new ConfigurationError('INVALID_CONFIG', 'app.permissions is declared, which a desktop() target cannot set');
  }
  const { bundleId, appPath, launchArguments } = desktopApp(app);
  if (bundleId === undefined && appPath === undefined) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      "a desktop() target needs app.bundleId or app.appPath: it launches an installed app, such as app: { bundleId: 'com.example.app' } or app: { appPath: 'build/Example.app' }",
    );
  }
  if (appPath !== undefined && !/\.app[/\\]?$/.test(appPath) && !/\.exe$/i.test(appPath)) {
    throw new ConfigurationError('INVALID_CONFIG', `app.appPath must name a macOS .app bundle or a Windows .exe, got ${JSON.stringify(appPath)}`);
  }
  if (platform === 'windows' && launchArguments !== undefined && !Array.isArray(launchArguments)) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      "app.launchArguments is an object, which only a macOS app reads, as user defaults; a Windows desktop() target takes a list of command-line arguments, such as ['--profile', 'test']",
    );
  }
  if (bundleId !== undefined) return { appIdentity: bundleId };
  return appPath === undefined ? {} : { appIdentity: path.posix.normalize(appPath.replaceAll('\\', '/')).replace(/(.)\/$/, '$1') };
}

export function desktopApp(declared: EngineAppDeclaration): DesktopApp {
  const bundleId = nonEmpty(declared['bundleId'], 'app.bundleId');
  const appPath = nonEmpty(declared['appPath'], 'app.appPath');
  const launchArguments = checkLaunchArguments('app.launchArguments', declared['launchArguments']);
  return {
    ...(bundleId === undefined ? {} : { bundleId }),
    ...(appPath === undefined ? {} : { appPath }),
    ...(launchArguments === undefined ? {} : { launchArguments }),
  };
}

function nonEmpty(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '') throw new ConfigurationError('INVALID_CONFIG', `${label} must be a non-empty string`);
  return value;
}

export function launchArgumentList(app: Pick<DesktopApp, 'launchArguments'>, platform: DesktopPlatform): readonly string[] {
  const { launchArguments } = app;
  if (launchArguments === undefined) return [];
  if (isArgumentList(launchArguments)) return launchArguments;
  if (platform !== 'macos') throw new ConfigurationError('INVALID_CONFIG', 'app.launchArguments is an object, which only a macOS app reads; a Windows desktop() target takes a list of command-line arguments');
  return appleUserDefaults(launchArguments);
}

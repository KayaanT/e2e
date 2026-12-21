import path from 'node:path';
import { ConfigurationError, rejectUnknownKeys, type EngineAppDeclaration } from '@e2e-dev/core/engine';
import { assertLaunchArgumentsFor, checkLaunchArguments, type ResolvedLaunchArguments } from './launch-arguments.ts';
import { checkLinkBase, isLink } from './links.ts';
import type { LaunchPermissions, MobilePlatform, PermissionState } from './options.ts';
import { assertPermissions } from './permissions.ts';

export interface MobileAppDeclaration {
  readonly bundleId?: string | undefined;
  readonly appPath?: string | undefined;
  readonly launchArguments?: ResolvedLaunchArguments | undefined;
  readonly permissions?: LaunchPermissions | undefined;
  readonly linkBase?: string | undefined;
  readonly identity?: string | undefined;
}

const LOOPBACK_NOTES: Readonly<Record<MobilePlatform, string>> = {
  ios: "a simulator shares this machine's loopback, and a hosted device cannot reach it at all",
  android: "127.0.0.1 on an Android emulator is the emulator itself (this machine is 10.0.2.2), and a hosted device cannot reach this machine's loopback at all",
};

const APP_KEYS: readonly string[] = [
  'url',
  'basicAuth',
  'environment',
  ...Object.keys({ identity: true, bundleId: true, appPath: true, launchArguments: true, permissions: true, linkBase: true } satisfies Record<keyof MobileAppDeclaration, true>),
];

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function launchPermissions(raw: unknown): LaunchPermissions | undefined {
  if (raw === 'all') return raw;
  if (typeof raw !== 'object' || raw === null) return undefined;
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, PermissionState] => entry[1] !== undefined));
}

function nonBlank(declared: EngineAppDeclaration, field: keyof MobileAppDeclaration): void {
  const value = declared[field];
  if (value !== undefined && (typeof value !== 'string' || value.trim() === '')) {
    throw new ConfigurationError('INVALID_CONFIG', `app.${field} must be a non-empty string`);
  }
}

export function mobileApp(declared: EngineAppDeclaration): MobileAppDeclaration {
  return {
    bundleId: optionalString(declared['bundleId']),
    appPath: optionalString(declared['appPath']),
    linkBase: optionalString(declared['linkBase']),
    identity: optionalString(declared['identity']),
    launchArguments: checkLaunchArguments('app.launchArguments', declared['launchArguments']),
    permissions: launchPermissions(declared['permissions']),
  };
}

export function validateApp(declared: EngineAppDeclaration, fileApp: boolean, platform: MobilePlatform): { readonly appIdentity: string } {
  rejectUnknownKeys('app', declared, APP_KEYS);
  nonBlank(declared, 'bundleId');
  nonBlank(declared, 'appPath');
  if (fileApp) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      "app.url names a file on this machine, and a mobile() target drives an installed app, not a local file; test the app with app.bundleId or app.appPath",
    );
  }
  if (declared.url !== undefined) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `app.url is declared, but a mobile() target cannot open a website in the device's browser yet; test the installed app with app.bundleId or app.appPath. When it lands, note that ${LOOPBACK_NOTES[platform]}`,
    );
  }
  const app = mobileApp(declared);
  if (app.bundleId === undefined && app.appPath === undefined) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      "mobile() needs app.bundleId or app.appPath: it launches an installed app, such as app: { bundleId: 'com.example.app' }",
    );
  }
  if (app.bundleId !== undefined && isLink(app.bundleId)) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      'app.bundleId names an app by bundle id, package, or display name, not a link; a test opens a deep link or web link with screen.navigate',
    );
  }
  checkLinkBase(declared['linkBase']);
  assertLaunchArgumentsFor(platform, 'app.launchArguments', app.launchArguments);
  if (declared['permissions'] !== undefined) assertPermissions('app.permissions', declared['permissions'], 'INVALID_CONFIG');
  return { appIdentity: app.bundleId ?? path.posix.normalize(app.appPath!.split(path.sep).join('/')) };
}

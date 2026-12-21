import { createRequire } from 'node:module';
import path from 'node:path';
import { ConfigurationError } from './error-classes.ts';

export interface RealmSlot<T> {
  set(host: object, value: T): void;
  get(host: unknown): T | undefined;
  delete(host: object): void;
}

export function realmSlot<T>(key: string | symbol): RealmSlot<T> {
  const symbol = typeof key === 'symbol' ? key : Symbol.for(key);
  return {
    set(host, value) {
      Object.defineProperty(host, symbol, {
        value,
        enumerable: false,
        configurable: true,
        writable: false,
      });
    },
    get(host) {
      if ((typeof host !== 'object' || host === null) && typeof host !== 'function') {
        return undefined;
      }
      return (host as Record<PropertyKey, unknown>)[symbol] as T | undefined;
    },
    delete(host) {
      delete (host as Record<PropertyKey, unknown>)[symbol];
    },
  };
}

interface LoadedCopy {
  readonly version: string;
  readonly root: string;
}

const versionSkewBrand = Symbol.for('e2e.versionSkew.v1');

export function isVersionSkewError(value: unknown): value is { readonly code: string; readonly message: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { [versionSkewBrand]?: unknown })[versionSkewBrand] === true &&
    typeof (value as { code?: unknown }).code === 'string' &&
    typeof (value as { message?: unknown }).message === 'string'
  );
}

function claimVersion(): void {
  let loaded: LoadedCopy;
  try {
    const require = createRequire(import.meta.url);
    const manifest = require.resolve('../../package.json');
    const read = require(manifest) as { name?: unknown; version?: unknown };
    if (read.name !== '@e2e-dev/core' || typeof read.version !== 'string') return;
    loaded = { version: read.version, root: path.dirname(manifest) };
  } catch {
    return;
  }
  const slot = realmSlot<LoadedCopy>('e2e.loadedVersion.v1');
  const first = slot.get(process);
  if (first === undefined) {slot.set(process, loaded);}
  else if (first.version !== loaded.version) {
    const error = new ConfigurationError(
      'INVALID_CONFIG',
      `@e2e-dev/core ${loaded.version} (${loaded.root}) was loaded into a process that already runs @e2e-dev/core ${first.version} (${first.root}). ` +
        "Install one version of e2e and @e2e-dev/core for the project and every package it loads (`npm ls e2e @e2e-dev/core` lists them), and run the project's own e2e.",
    );
    Object.defineProperty(error, versionSkewBrand, { value: true, enumerable: false });
    throw error;
  }
}

claimVersion();

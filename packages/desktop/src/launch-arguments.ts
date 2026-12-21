import type { LaunchArgumentValue } from '@e2e-dev/core';
import { ConfigurationError } from '@e2e-dev/core/engine';

export type ResolvedLaunchArguments = readonly string[] | Readonly<Record<string, LaunchArgumentValue>>;

export function isArgumentList(launchArguments: ResolvedLaunchArguments): launchArguments is readonly string[] {
  return Array.isArray(launchArguments);
}

const PLIST_UNQUOTED = /^[A-Za-z0-9_$/:.][A-Za-z0-9_$/:.-]*$/;

const CONTROL_OR_NON_SPACE_WHITESPACE = /[^\S ]|\p{Cc}/u;

const LAUNCH_ARGUMENTS_SHAPE = 'an array of strings or an object of argument name to string, number, boolean, or array of strings';

export function checkLaunchArguments(label: string, declared: unknown): ResolvedLaunchArguments | undefined {
  if (declared === undefined) return undefined;
  if (Array.isArray(declared)) {
    const index = declared.findIndex((argument) => typeof argument !== 'string');
    if (index !== -1) {
      fail(`${label} must be ${LAUNCH_ARGUMENTS_SHAPE}; item ${index} is ${describe(declared[index])}`);
    }
    const nul = declared.findIndex((argument: string) => argument.includes('\u0000'));
    if (nul !== -1) fail(`${label} item ${nul} holds a NUL character`);
    return declared as readonly string[];
  }

  if (!isPlainObject(declared)) {
    fail(`${label} must be ${LAUNCH_ARGUMENTS_SHAPE}, got ${describe(declared)}`);
  }
  const entries: [string, LaunchArgumentValue][] = [];
  for (const [name, value] of Object.entries(declared)) {
    if (value === undefined) continue;
    if (name === '') fail(`${label} has an empty argument name`);
    if (CONTROL_OR_NON_SPACE_WHITESPACE.test(name)) {
      fail(`${label} argument name ${JSON.stringify(name)} must have no control characters and no whitespace other than a space`);
    }
    if (name !== name.trim()) {
      fail(`${label} argument name ${JSON.stringify(name)} must not start or end with a space`);
    }
    if (name.startsWith('-')) {
      fail(`${label} argument name ${JSON.stringify(name)} starts with a dash; remove the dash, the engine adds it`);
    }
    if (Array.isArray(value)) {
      const index = value.findIndex((item) => typeof item !== 'string');
      if (index !== -1) fail(`${label}.${name} must be a string, number, boolean, or array of strings; item ${index} is ${describe(value[index])}`);
    } else if (!isLaunchArgumentScalar(value)) {
      fail(`${label}.${name} must be a string, number, boolean, or array of strings, got ${describe(value)}`);
    }
    if (holdsNul(value)) fail(`${label}.${name} holds a NUL character`);
    entries.push([name, value]);
  }
  return Object.fromEntries(entries);
}

export function appleUserDefaults(launchArguments: ResolvedLaunchArguments): readonly string[] {
  if (isArgumentList(launchArguments)) return launchArguments;
  return Object.entries(launchArguments).flatMap(([name, value]) => [`-${name}`, appleUserDefault(value)]);
}

function appleUserDefault(value: LaunchArgumentValue): string {
  if (typeof value === 'boolean') return value ? 'YES' : 'NO';
  if (typeof value === 'number' || typeof value === 'string') return plistString(String(value));
  return `(${value.map(plistString).join(', ')})`;
}

function plistString(item: string): string {
  return PLIST_UNQUOTED.test(item) && !item.startsWith('//') ? item : `"${item.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function isLaunchArgumentScalar(value: unknown): value is string | number | boolean {
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
}

function holdsNul(value: LaunchArgumentValue): boolean {
  if (typeof value === 'string') return value.includes('\u0000');
  return typeof value === 'object' && value.some((item) => item.includes('\u0000'));
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'object') {
    const name: unknown = (value as { constructor?: { name?: unknown } }).constructor?.name;
    if (isPlainObject(value) || typeof name !== 'string' || name === '') return 'an object';
    return `a ${name}`;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return String(value);
    if (Math.abs(value) > Number.MAX_SAFE_INTEGER) return 'a number beyond 2^53 - 1';
  }
  return `a ${typeof value}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function fail(message: string): never {
  throw new ConfigurationError('INVALID_CONFIG', message);
}

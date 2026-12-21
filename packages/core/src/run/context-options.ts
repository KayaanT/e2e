import { snapshotJsonOptions } from '../internal/json-value.ts';
import { TestError } from '../internal/errors.ts';

const CONTEXT_NAME_PATTERN = /^(?!\.+$)[A-Za-z0-9_.-]{1,64}$/;

export function checkContextName(name: unknown, api: string): asserts name is string {
  if (typeof name !== 'string' || !CONTEXT_NAME_PATTERN.test(name)) {
    throw new TestError('INVALID_ARGUMENT', `${api} needs a name of 1 through 64 ASCII letters, digits, "_", "-", or "." with at least one character other than "."`);
  }
}

export function checkSignal(api: string, signal: unknown): asserts signal is AbortSignal | undefined {
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TestError('INVALID_ARGUMENT', `${api} signal must be an AbortSignal`);
}

export function checkStorage(api: string, storage: unknown): Blob | undefined {
  if (storage === undefined || storage instanceof Blob) return storage;
  throw new TestError('INVALID_ARGUMENT', `${api} storage must be the Blob context.storage.get() returned`);
}

export function checkOverrides(api: string, value: unknown): object | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TestError('INVALID_ARGUMENT', `${api} overrides must be an object`);
  }
  return snapshotJsonOptions(value, `${api} overrides`);
}

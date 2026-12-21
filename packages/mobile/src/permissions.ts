import { ConfigurationError, rejectUnknownKeys, TestError } from '@e2e-dev/core/engine';
import { DEVICE_PERMISSIONS, type PermissionState } from './options.ts';

const PERMISSION_STATES: readonly string[] = Object.keys({ grant: true, deny: true, reset: true } satisfies Record<PermissionState, true>);

export function assertPermissions(label: string, permissions: unknown, code: 'INVALID_CONFIG' | 'INVALID_ARGUMENT'): void {
  if (permissions === 'all') return;
  const prototype: unknown = typeof permissions === 'object' && permissions !== null ? Object.getPrototypeOf(permissions) : undefined;
  if (prototype !== Object.prototype && prototype !== null) {
    permissionError(code, `${label} must be 'all' or a plain object of permission names to ${PERMISSION_STATES.join(', ')}`);
  }
  rejectUnknownKeys(label, permissions as object, DEVICE_PERMISSIONS, code);
  for (const [name, state] of Object.entries(permissions as Record<string, unknown>)) {
    if (state !== undefined) assertPermission(label, name, state, code);
  }
}

export function assertPermission(label: string, name: unknown, state: unknown, code: 'INVALID_CONFIG' | 'INVALID_ARGUMENT'): void {
  if (typeof name !== 'string') {
    permissionError(code, `${label} permission must be one of ${DEVICE_PERMISSIONS.join(', ')}, got type ${typeof name}`);
  }
  if (!(DEVICE_PERMISSIONS as readonly string[]).includes(name)) rejectUnknownKeys(label, { [name]: state }, DEVICE_PERMISSIONS, code);
  if (!PERMISSION_STATES.includes(state as string)) {
    permissionError(code, `${label}.${name} must be one of ${PERMISSION_STATES.join(', ')}, got ${typeof state === 'string' ? `"${state}"` : String(state)}`);
  }
}

function permissionError(code: 'INVALID_CONFIG' | 'INVALID_ARGUMENT', message: string): never {
  throw code === 'INVALID_CONFIG' ? new ConfigurationError(code, message) : new TestError(code, message);
}

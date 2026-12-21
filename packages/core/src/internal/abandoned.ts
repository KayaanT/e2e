import { abandonedRejectionsBrand } from './brands.ts';
import { realmSlot } from './realm-slot.ts';

let workLeftBehind = false;

const abandonedSlot = realmSlot<WeakSet<object>>(abandonedRejectionsBrand);

function abandonedRejections(): WeakSet<object> {
  let known = abandonedSlot.get(globalThis);
  if (known === undefined) {
    known = new WeakSet();
    abandonedSlot.set(globalThis, known);
  }
  return known;
}

export function markAbandonedRejection(cause: unknown): void {
  if (typeof cause === 'object' && cause !== null) abandonedRejections().add(cause);
}

export function isAbandonedRejection(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null && abandonedRejections().has(cause);
}

export function relocateStack(error: Error, stack: string | undefined): void {
  if (stack === undefined) return;
  const frames = stack.split('\n').slice(1).join('\n');
  error.stack = `${error.name}: ${error.message}\n${frames}`;
}

export function leaveWorkBehind(): void {
  workLeftBehind = true;
}

export function leftWorkBehind(): boolean {
  return workLeftBehind;
}

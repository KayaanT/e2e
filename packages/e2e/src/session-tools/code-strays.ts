import { AsyncLocalStorage } from 'node:async_hooks';
import { classifyError } from '@e2e-dev/core/lib/internal/errors';

interface Call {
  tell: ((cause: unknown) => void) | undefined;
}

const calls = new AsyncLocalStorage<Call>();

export function asRunCodeCall<T>(tell: (cause: unknown) => void, body: () => T): { readonly result: T; readonly end: () => void } {
  const call: Call = { tell };
  return { result: calls.run(call, body), end: () => void (call.tell = undefined) };
}

export function claimRunCodeStray(cause: unknown, warn: (message: string) => void): boolean {
  const call = calls.getStore();
  if (call === undefined) return false;
  if (call.tell !== undefined) {
    call.tell(cause);
    return true;
  }
  warn(`code a run_code call left running failed after the call ended: ${classifyError(cause).message}`);
  return true;
}

export function queueRunCodeMicrotask(callback: () => void): void {
  if (typeof callback !== 'function') return queueMicrotask(callback);
  queueMicrotask(() => {
    try {
      callback();
    } catch (cause) {
      process.nextTick(() => {
        throw cause;
      });
    }
  });
}

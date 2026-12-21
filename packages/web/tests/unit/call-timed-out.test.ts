import { describe, expect, it } from 'vitest';
import { EngineError, type EngineCall } from '@e2e-dev/core/engine';
import { callTimedOut } from '../../src/operation-budget.ts';

const aborted = (reason: unknown): EngineCall => {
  const controller = new AbortController();
  controller.abort(reason);
  return { signal: controller.signal, timeoutMs: 1000, origin: 'test' };
};

describe('callTimedOut', () => {
  it('reads a timeout reason from this or another copy of the engine contract, and nothing else', () => {
    expect(callTimedOut(aborted(new EngineError('OPERATION_TIMEOUT', 'the operation exceeded its 1000ms budget', { retryable: false })))).toBe(true);
    class ForeignEngineError extends Error {
      override readonly name = 'EngineError';
      readonly code = 'OPERATION_TIMEOUT';
    }
    expect(callTimedOut(aborted(new ForeignEngineError('the operation exceeded its 1000ms budget')))).toBe(true);
    expect(callTimedOut(aborted(new EngineError('CANCELLED', 'cancelled', { retryable: false })))).toBe(false);
    expect(callTimedOut({ signal: new AbortController().signal, timeoutMs: 1000, origin: 'test' })).toBe(false);
  });
});

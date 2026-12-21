import { TestError } from '../internal/errors.ts';
import { MAX_TIMER_MS } from '../internal/time.ts';

export function resolveTimeout(requested: number | undefined, fallback: number): number {
  if (requested === undefined) return fallback;
  if (!Number.isSafeInteger(requested) || requested <= 0) {
    throw new TestError('INVALID_ARGUMENT', 'timeout must be a positive integer');
  }
  if (requested > MAX_TIMER_MS) {
    throw new TestError('INVALID_ARGUMENT', `timeout must be at most ${MAX_TIMER_MS} milliseconds, got ${requested}`);
  }
  return requested;
}

export function resolveBoundedBudget(
  requested: number | undefined,
  limit: number,
  label: string,
): number {
  if (requested === undefined) return limit;
  if (!Number.isSafeInteger(requested) || requested <= 0) {
    throw new TestError('INVALID_ARGUMENT', `${label} must be a positive integer`);
  }
  if (requested > limit) {
    throw new TestError(
      'INVALID_ARGUMENT',
      `${label} ${requested} exceeds the resolved limit ${limit}`,
    );
  }
  return requested;
}

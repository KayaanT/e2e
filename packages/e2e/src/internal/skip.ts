import { currentAttempt, type PublishedAttempt } from '../expect/attempt.ts';
import type { AttemptBudget } from '@e2e-dev/core/lib/run/budget';
import type { StepRecorder } from '@e2e-dev/core/lib/run/steps';
import { CollectionError, TestError } from '@e2e-dev/core/lib/internal/errors';
import { LATE_VERDICT } from './expected-failure.ts';
import type { SelfSkipCause } from '../run/records.ts';
import { readRunningCondition } from './condition.ts';

const runtimeSkipBrand: unique symbol = Symbol.for('e2e.runtimeSkip.v1');

const RUNTIME_SKIP_APIS = {
  'test.skip': { cause: 'explicit', hint: 'to skip at collection, pass { skip: true } or a reason string as the test option' },
  'test.fixme': { cause: 'fixme', hint: 'to mark a test fixme at collection, register it with test.fixme(title, fn)' },
} as const satisfies Record<string, { readonly cause: SelfSkipCause; readonly hint: string }>;

type RuntimeSkipCause = (typeof RUNTIME_SKIP_APIS)[keyof typeof RUNTIME_SKIP_APIS]['cause'];

class RuntimeSkip {
  readonly [runtimeSkipBrand] = true as const;
  readonly reason: string;
  readonly cause: RuntimeSkipCause;

  constructor(reason: string | undefined, cause: RuntimeSkipCause) {
    this.reason = reason === undefined || reason.trim() === '' ? 'skipped' : reason;
    this.cause = cause;
  }
}

export interface CaughtRuntimeSkip {
  readonly reason: string;
  readonly cause: RuntimeSkipCause;
}

export function isRuntimeSkip(value: unknown): value is CaughtRuntimeSkip {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { [runtimeSkipBrand]?: unknown })[runtimeSkipBrand] === true &&
    typeof (value as { reason?: unknown }).reason === 'string' &&
    isRuntimeSkipCause((value as { cause?: unknown }).cause)
  );
}

function isRuntimeSkipCause(value: unknown): value is RuntimeSkipCause {
  return value === 'explicit' || value === 'fixme';
}

export function attemptStep(steps: StepRecorder, budget: AttemptBudget): NonNullable<PublishedAttempt['step']> {
  return (title, body) => steps.group(title, body, { passesThrough: isRuntimeSkip, signal: budget.signal });
}

export type ModifierCall =
  | { readonly kind: 'register'; readonly title: string; readonly fn: unknown }
  | { readonly kind: 'runtime'; readonly condition: unknown; readonly reason: string | undefined };

export function parseModifierCall(args: readonly unknown[]): ModifierCall {
  const [first, second] = args;
  if (typeof first === 'string' && typeof second === 'function') {
    return { kind: 'register', title: first, fn: second };
  }
  if (args.length <= 1 && (first === undefined || typeof first === 'string')) {
    return { kind: 'runtime', condition: true, reason: first };
  }
  return { kind: 'runtime', condition: first, reason: typeof second === 'string' ? second : undefined };
}

export function fixmeReason(reason?: string): string {
  return reason === undefined || reason.trim() === '' ? 'fixme' : `fixme: ${reason}`;
}

export function skipRunningTest(
  api: keyof typeof RUNTIME_SKIP_APIS,
  condition: unknown,
  reason: string | undefined,
): void {
  const attempt = currentAttempt();
  if (attempt === undefined) {
    throw new CollectionError(
      `${api}(condition, reason) skips the running test and must be called inside a test body; ${RUNTIME_SKIP_APIS[api].hint}`,
    );
  }
  if (!readRunningCondition(`${api}()`, condition)) return;
  if (attempt.testKind === 'setup') {
    throw new TestError('INVALID_ARGUMENT', `${api}() cannot skip a setup test: the sessions it declares are owed to their consumers`);
  }
  // oxlint-disable-next-line typescript/only-throw-error -- skip is a branded verdict that the attempt runner handles before error classification
  throw new RuntimeSkip(reason, RUNTIME_SKIP_APIS[api].cause);
}

export function recordTeardownThrow(cause: unknown, agrees: boolean, record: (failure: unknown) => void): void {
  if (!isRuntimeSkip(cause)) return record(cause);
  if (agrees) return;
  const call = cause.cause === 'fixme' ? 'test.fixme()' : 'test.skip()';
  record(new TestError('INVALID_ARGUMENT', `${call} cannot skip ${LATE_VERDICT}; call it in the test body or a beforeEach hook`));
}

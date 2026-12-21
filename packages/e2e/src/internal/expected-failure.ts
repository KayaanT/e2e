import { currentAttempt } from '../expect/attempt.ts';
import { readRunningCondition } from './condition.ts';
import { CollectionError, TestError, type SerializedError } from '@e2e-dev/core/lib/internal/errors';

const DEFAULT_REASON = 'expected to fail';

/** What the report keeps for an attempt marked expected to fail. */
export interface ExpectedFailureInfo {
  readonly reason: string;
  /** The failure the mark covered; absent when the attempt passed, or failed with an error the mark does not cover. */
  readonly error?: SerializedError;
}

function expectedFailureReason(reason: string | undefined): string {
  return reason === undefined || reason.trim() === '' ? DEFAULT_REASON : reason;
}

export function expectedFailureOption(fail: boolean | string | undefined): string | undefined {
  if (fail === undefined || fail === false) return undefined;
  return expectedFailureReason(fail === true ? undefined : fail);
}

export function markRunningTestExpectedToFail(condition: unknown, reason: string | undefined): void {
  const attempt = currentAttempt();
  if (attempt === undefined) {
    throw new CollectionError(
      'test.fail(condition, reason) marks the running test and must be called inside a test body; to mark at collection, use test.fail(title, fn) or describe.fail(title, fn), or pass { fail: true } or a reason string as the test or describe option',
    );
  }
  if (!readRunningCondition('test.fail()', condition)) return;
  if (attempt.expectFailure === undefined) {
    throw new TestError('INVALID_ARGUMENT', `test.fail() cannot mark ${unmarkable(attempt)}`);
  }
  attempt.expectFailure(expectedFailureReason(reason));
}

export const LATE_VERDICT = 'a test from an afterEach hook or a fixture teardown: its verdict is already reached';

function unmarkable(attempt: { readonly testKind: 'test' | 'setup' }): string {
  if (attempt.testKind === 'setup') return 'a setup test: the sessions it declares are owed to their consumers';
  return 'a serial group member: the group passes or fails as one unit';
}

export function lateExpectedFailureError(): TestError {
  return new TestError('INVALID_ARGUMENT', `test.fail() cannot mark ${LATE_VERDICT}`);
}

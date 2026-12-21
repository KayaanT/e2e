import { currentAttempt } from '../expect/attempt.ts';
import { leftRunning } from '@e2e-dev/core/lib/run/operation-scope';
import { outlivesTest } from '../expect/poll-scope.ts';
import { markAbandonedRejection } from '@e2e-dev/core/lib/internal/abandoned';
import { CollectionError, TestError } from '@e2e-dev/core/lib/internal/errors';
import { runningSuiteHook } from './test-timeout.ts';

export async function runTestStep<T>(title: string, body: () => T | Promise<T>): Promise<T> {
  if (typeof title !== 'string' || title.trim() === '') {
    throw new TestError('INVALID_ARGUMENT', `test.step() title must be a non-empty string, got ${typeof title === 'string' ? 'a blank one' : typeof title}`);
  }
  if (typeof body !== 'function') {
    throw new TestError('INVALID_ARGUMENT', `test.step() takes a function after the title, got ${typeof body}`);
  }
  if (leftRunning()) {
    const error = new TestError('CANCELLED', 'test.step() was called after its test ended');
    markAbandonedRejection(error);
    throw error;
  }
  if (runningSuiteHook() !== undefined || outlivesTest()) return body();
  const attempt = currentAttempt();
  if (attempt === undefined) {
    throw new CollectionError('test.step(title, body) must be called inside a test body, a hook, or a fixture');
  }
  return attempt.step === undefined ? body() : attempt.step(title, body);
}

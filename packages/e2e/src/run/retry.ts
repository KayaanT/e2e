import type { SerializedError } from '@e2e-dev/core/lib/internal/errors';
import type { AttemptStatus, ResultStatus, SerialAttemptRecord } from './records.ts';

export function isCutSerialRetry(status: SerialAttemptRecord['status'], index: number, reachedMembers: boolean): boolean {
  return index > 0 && (status === 'interrupted' || !reachedMembers);
}

export interface RetryAttempt {
  readonly status: AttemptStatus;
  readonly error?: SerializedError | undefined;
}

export function isRetryEligible(attempt: RetryAttempt): boolean {
  if (attempt.status === 'timed-out') return true;
  const category = attempt.error?.category;
  return category === 'test' || category === 'infrastructure';
}

export async function runWithRetries(
  maxAttempts: number,
  interruptSignal: AbortSignal,
  runOnce: (attemptIndex: number) => Promise<RetryAttempt | undefined>,
  canRetry: () => boolean = () => true,
): Promise<ResultStatus> {
  const attempts: RetryAttempt[] = [];
  for (let attemptIndex = 0; attemptIndex < maxAttempts; attemptIndex += 1) {
    if (interruptSignal.aborted) break;
    const attempt = await runOnce(attemptIndex);
    if (attempt === undefined) break;
    attempts.push(attempt);
    if (attempt.status === 'passed' || attempt.status === 'interrupted' || attempt.status === 'skipped') break;
    if (!isRetryEligible(attempt) || !canRetry()) break;
  }
  return retryVerdict(attempts);
}

export function retryVerdict(attempts: readonly RetryAttempt[]): ResultStatus {
  let verdict: ResultStatus = 'failed';
  for (const [index, attempt] of attempts.entries()) {
    switch (attempt.status) {
      case 'passed':
        return index > 0 ? 'flaky' : 'passed';
      case 'interrupted':
        return index > 0 ? verdict : 'interrupted';
      case 'skipped':
        return 'skipped';
      default:
        verdict = attempt.status;
    }
  }
  return verdict;
}

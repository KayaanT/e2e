import { BLOCKABLE_CODES } from '@e2e-dev/core/lib/agent/executor';
import { recordedText, TestError, type ErrorPhase, type SerializedError } from '@e2e-dev/core/lib/internal/errors';
import type { ExpectedFailureInfo } from '../internal/expected-failure.ts';
import type { AgentErrorCode } from '@e2e-dev/core/lib/types';
import type { AttemptStatus } from './records.ts';

const MAX_REASON_BYTES = 8192;

const AUTHORING_CODES: ReadonlySet<string> = new Set([
  'INVALID_ARGUMENT',
  'INVALID_LOCATOR',
  'UNSUPPORTED_CAPABILITY',
  'STEP_NOT_AWAITED',
  'UNEXPECTED_PASS',
]);

const SUITE_PHASES: ReadonlySet<ErrorPhase | undefined> = new Set(['beforeAll', 'afterAll']);

interface MarkableAttempt {
  status: AttemptStatus;
  error?: SerializedError;
  skip?: unknown;
  readonly secondaryErrors: readonly SerializedError[];
  expectedFailure?: ExpectedFailureInfo;
}

export interface ExpectedFailureSerializer {
  readonly serialize: (error: TestError) => SerializedError;
  readonly redact: (text: string) => string;
}

function isProductFailure(error: SerializedError): boolean {
  return (
    error.category === 'test' &&
    !BLOCKABLE_CODES.has(error.code as AgentErrorCode) &&
    !AUTHORING_CODES.has(error.code) &&
    !SUITE_PHASES.has(error.phase)
  );
}

export function settleExpectedFailure(record: MarkableAttempt, mark: string | undefined, { serialize, redact }: ExpectedFailureSerializer): void {
  if (mark === undefined || record.status === 'skipped' || record.skip !== undefined) return;
  const reason = recordedText(mark, redact, MAX_REASON_BYTES);
  if (record.status === 'passed') {
    record.status = 'failed';
    record.error = serialize(
      new TestError('UNEXPECTED_PASS', `test is marked test.fail (${JSON.stringify(reason)}) but passed; remove the mark if it is fixed`),
    );
    record.expectedFailure = { reason };
    return;
  }
  const error = record.error;
  const covered =
    (record.status === 'failed' || record.status === 'timed-out') &&
    error !== undefined &&
    isProductFailure(error) &&
    record.secondaryErrors.every((secondary) => secondary.phase === 'cleanup' || isProductFailure(secondary));
  if (covered) {
    record.status = 'passed';
    delete record.error;
    record.expectedFailure = { reason, error };
    return;
  }
  record.expectedFailure = { reason };
}

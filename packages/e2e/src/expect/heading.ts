import { isE2EError, TestError } from '@e2e-dev/core/lib/internal/errors';

export function withMessage(message: string | undefined, text: string): string {
  return message === undefined ? text : `${message}: ${text}`;
}

export function labelAmbiguous(error: unknown, message: string | undefined): unknown {
  if (message === undefined || !isE2EError(error) || error.code !== 'LOCATOR_AMBIGUOUS') return error;
  return new TestError('LOCATOR_AMBIGUOUS', withMessage(message, error.message), {
    ...(error.details === undefined ? {} : { details: error.details }),
    cause: error,
  });
}

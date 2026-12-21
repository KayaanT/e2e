/** The base error classes, in a module that imports nothing so `realm-slot.ts` can throw one as it loads. */

export type ErrorCategory =
  | 'test'
  | 'configuration'
  | 'infrastructure'
  | 'internal'
  | 'interrupted';

/**
 * Structured facts of one failure, beside its prose message. An assertion
 * carries what it expected and observed and how many nodes matched; a
 * locator failure carries the locator as written, what it asked for, and
 * how long it waited. Text fields are bounded when serialized.
 */
export interface ErrorDetails {
  readonly locator?: string;
  readonly expected?: string;
  readonly observed?: string;
  readonly matches?: number;
  readonly role?: string;
  readonly name?: string;
  readonly testId?: string;
  readonly waitedMs?: number;
}

/** Marks classified errors so instances survive isolated module realms. */
export const E2E_ERROR_MARKER = Symbol.for('e2e.error.v1');

/** Options every runner error accepts. */
export interface E2EErrorOptions {
  retryable?: boolean;
  cause?: unknown;
  /** Structured facts of the failure; see `ErrorDetails`. */
  details?: ErrorDetails;
}

const DEFAULT_STACK_TRACE_LIMIT = 10;
const FAILURE_STACK_FRAMES = 20;

export function captureFailureStack(error: Error, constructor: new (...args: never[]) => Error): void {
  const limit = Error.stackTraceLimit;
  if (limit !== DEFAULT_STACK_TRACE_LIMIT) return;
  Error.stackTraceLimit = FAILURE_STACK_FRAMES;
  try {
    Error.captureStackTrace(error, constructor);
  } finally {
    Error.stackTraceLimit = limit;
  }
}

/** Base class for every runner-classified error. */
export class E2EError extends Error {
  readonly category: ErrorCategory;
  readonly code: string;
  readonly retryable: boolean;
  readonly details: ErrorDetails | undefined;
  readonly [E2E_ERROR_MARKER] = true;

  constructor(category: ErrorCategory, code: string, message: string, options: E2EErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    captureFailureStack(this, new.target);
    this.name = 'E2EError';
    this.category = category;
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.details = options.details;
  }
}

export class ConfigurationError extends E2EError {
  constructor(code: string, message: string, options: Omit<E2EErrorOptions, 'retryable'> = {}) {
    super('configuration', code, message, options);
    this.name = 'ConfigurationError';
  }
}

import { classifyError, E2EError, isE2EError, type ErrorCategory } from '../internal/errors.ts';
import type { AgentErrorCode } from '../types.ts';

export type BlockedCategory =
  | 'credentials'
  | 'environment'
  | 'seed_data'
  | 'test_setup'
  | 'automation';

export const AGENT_CODE_TABLE: Readonly<
  Record<AgentErrorCode, { category: ErrorCategory; blockedCategory?: BlockedCategory; modelUnreachable?: true }>
> = {
  AUTH_CREDENTIAL_UNAVAILABLE: { category: 'configuration', blockedCategory: 'credentials' },
  AUTH_CREDENTIAL_INVALID: { category: 'configuration', blockedCategory: 'credentials' },
  SECRET_UNAVAILABLE: { category: 'configuration', blockedCategory: 'credentials' },
  ENVIRONMENT_UNAVAILABLE: { category: 'infrastructure', blockedCategory: 'environment' },
  APP_UNREACHABLE: { category: 'infrastructure', blockedCategory: 'environment' },
  APP_ALREADY_RUNNING: { category: 'infrastructure', blockedCategory: 'environment' },
  SEED_DATA_MISSING: { category: 'configuration', blockedCategory: 'seed_data' },
  TEST_SETUP_FAILED: { category: 'configuration', blockedCategory: 'test_setup' },
  APP_NOT_OPEN: { category: 'test', blockedCategory: 'test_setup' },
  POLICY_DENIED: { category: 'configuration', blockedCategory: 'test_setup' },
  MODEL_UNAVAILABLE: { category: 'configuration', blockedCategory: 'automation', modelUnreachable: true },
  AUTOMATION_UNSUPPORTED: { category: 'test', blockedCategory: 'automation' },
  STEP_BUDGET_EXHAUSTED: { category: 'test', blockedCategory: 'automation' },
  STEP_TIMEOUT: { category: 'test', blockedCategory: 'automation' },
  CONTEXT_OVERFLOW: { category: 'test', blockedCategory: 'automation' },
  MODEL_REFUSED: { category: 'test', blockedCategory: 'automation' },
  MODEL_PROVIDER_FAILED: { category: 'infrastructure', modelUnreachable: true },
  CANCELLED: { category: 'infrastructure' },
  AUTHENTICATION_FAILED: { category: 'test' },
  MODEL_OUTPUT_INVALID: { category: 'test' },
  LOCATOR_NOT_FOUND: { category: 'test' },
  LOCATOR_AMBIGUOUS: { category: 'test' },
  ACTION_FAILED: { category: 'test' },
  STEP_NO_CONCLUSION: { category: 'test' },
  ASSERTION_FAILED: { category: 'test' },
  ASSERTION_INCONCLUSIVE: { category: 'test' },
  REPLAY_STALE: { category: 'configuration' },
  REPLAY_MISSING: { category: 'configuration' },
};

export const CATEGORY_BY_CODE: Readonly<Record<AgentErrorCode, ErrorCategory>> =
  Object.fromEntries(
    Object.entries(AGENT_CODE_TABLE).map(([code, entry]) => [code, entry.category]),
  ) as Record<AgentErrorCode, ErrorCategory>;

export const MODEL_UNREACHABLE_CODES: ReadonlySet<string> = new Set(
  Object.entries(AGENT_CODE_TABLE)
    .filter(([, entry]) => entry.modelUnreachable === true)
    .map(([code]) => code),
);

export function isModelUnreachable(error: unknown): boolean {
  if (!isE2EError(error)) return false;
  return MODEL_UNREACHABLE_CODES.has(error.code);
}

const AGENT_ERROR_MARKER = Symbol.for('e2e.agent-error.v1');

/**
 * Runner-classified agent failure (spec api/e2e.d.ts). It extends the internal
 * error base so category, exit code, retry eligibility, and report
 * serialization stay consistent with every other runner error.
 */
export class AgentError extends E2EError {
  /** Closed union, assigned by the runner, never taken from model text. */
  override readonly code: AgentErrorCode;
  /** Sanitized, bounded prose; the same value as `message`. */
  readonly explanation: string;
  /** Artifact path, present only when evidence was captured and permitted. */
  readonly screenshot?: string;
  /** True when this failure reports a blocked step, not a product failure. */
  readonly blocked: boolean;

  constructor(
    code: AgentErrorCode,
    explanation: string,
    options: { screenshot?: string; cause?: unknown; blocked?: boolean } = {},
  ) {
    super(CATEGORY_BY_CODE[code], code, explanation, options);
    this.name = new.target.name;
    Object.defineProperty(this, AGENT_ERROR_MARKER, { value: true });
    this.code = code;
    this.explanation = explanation;
    this.blocked = options.blocked === true;
    if (options.screenshot !== undefined) this.screenshot = options.screenshot;
  }
}

export class ActionHookError extends AgentError {}

const AGENT_CODES: ReadonlySet<string> = new Set(Object.keys(CATEGORY_BY_CODE));

export function isAgentErrorCode(value: unknown): value is AgentErrorCode {
  return typeof value === 'string' && AGENT_CODES.has(value);
}

export function toAgentError(cause: unknown): AgentError {
  if (isAgentError(cause)) return cause;
  const classified = classifyError(cause);
  if (isAgentErrorCode(classified.code)) {
    return new AgentError(classified.code, classified.message, { cause });
  }
  if (classified.code === 'UNSUPPORTED_CAPABILITY' || classified.code === 'INVALID_CONFIG') {
    return new AgentError('POLICY_DENIED', classified.message, { cause });
  }
  if (classified.category === 'infrastructure') {
    return new AgentError('APP_UNREACHABLE', classified.message, { cause });
  }
  return new AgentError('ACTION_FAILED', classified.message, { cause });
}

/**
 * True when a thrown value is an agent error from this or another realm.
 * Identity rides on a global symbol marker, not the class name, so subclasses
 * keep honest names and `instanceof` never spans realms.
 */
export function isAgentError(value: unknown): value is AgentError {
  return (
    value instanceof Error &&
    AGENT_ERROR_MARKER in value &&
    'code' in value &&
    isAgentErrorCode(value.code)
  );
}

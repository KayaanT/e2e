import type { Observation, EngineCall } from '../engine/surface.ts';
import type { DebugTrace } from '../internal/debug.ts';
import { asEngineError, isE2EError } from '../internal/errors.ts';
import { timestamp } from '../internal/ids.ts';
import { POLL_INTERVAL_MS, sleep, type Deadline } from '../internal/time.ts';
import type { LocatorEngine } from '../locator/engine.ts';
import type { StepActivity, StepEvent, StepRecorder } from '../run/steps.ts';
import { AgentError, toAgentError } from './error.ts';

export function boundedOperation(
  engine: LocatorEngine,
  actionTimeout: number,
  deadline: Deadline,
): EngineCall {
  return { ...engine.operation(Math.max(1, Math.min(actionTimeout, deadline.remaining()))), origin: 'agent' };
}

export function recordPolicyEvent(
  steps: StepRecorder,
  name: string,
  decision: 'allowed' | 'denied',
  code?: string,
): void {
  steps.recordEvent({
    kind: 'policy',
    startedAt: timestamp(),
    durationMs: 0,
    status: decision === 'allowed' ? 'passed' : 'failed',
    name,
    decision,
    ...(code === undefined ? {} : { code }),
  });
}

export interface PhaseHost {
  readonly steps: StepRecorder;
  readonly debug?: DebugTrace | undefined;
  readonly redact: (text: string) => string;
}

export interface PhaseSpec {
  readonly api: string;
  readonly kind: StepEvent['kind'];
  readonly phase: 'agent.observe' | 'agent.model' | 'agent.action' | 'agent.cache';
  readonly name?: string;
}

const ACTIVITY_BY_PHASE: Readonly<Record<PhaseSpec['phase'], StepActivity | undefined>> = {
  'agent.observe': 'observe',
  'agent.model': 'model',
  'agent.action': 'action',
  'agent.cache': undefined,
};

export async function instrumentPhase<Value>(
  host: PhaseHost,
  spec: PhaseSpec,
  body: () => Promise<Value>,
  detail?: (value: Value) => Partial<StepEvent>,
): Promise<Value> {
  const startedAt = timestamp();
  const startedMs = Date.now();
  const activity = ACTIVITY_BY_PHASE[spec.phase];
  if (activity !== undefined) host.steps.activity(activity);
  try {
    const value = await body();
    const eventDetail = detail?.(value);
    host.steps.recordEvent({
      kind: spec.kind,
      startedAt,
      durationMs: Date.now() - startedMs,
      status: 'passed',
      ...(spec.name === undefined ? {} : { name: spec.name }),
      ...eventDetail,
    });
    return value;
  } catch (cause) {
    const error = toAgentError(cause);
    host.steps.recordEvent({
      kind: spec.kind,
      startedAt,
      durationMs: Date.now() - startedMs,
      status: error.code === 'CANCELLED' ? 'cancelled' : 'failed',
      ...(spec.name === undefined ? {} : { name: spec.name }),
      code: phaseErrorCode(cause),
      ...(error.message.trim() === '' ? {} : { detail: `${spec.name === undefined ? '' : `${spec.name}: `}${host.redact(error.message).split('\n')[0]!.trim()}` }),
    });
    throw error;
  } finally {
    host.debug?.record(spec.phase, Date.now() - startedMs);
  }
}

export function checkStepClock(options: {
  readonly signal: AbortSignal;
  readonly deadline: Deadline;
  readonly api: string;
  readonly timeoutMs: number;
  readonly cause?: unknown;
}): void {
  const detail = options.cause === undefined ? {} : { cause: options.cause };
  if (options.signal.aborted) {
    throw new AgentError('CANCELLED', `${options.api} was cancelled`, detail);
  }
  if (options.deadline.expired() || timedOutAtDeadline(options.cause, options.deadline)) {
    throw new AgentError(
      'STEP_TIMEOUT',
      `${options.api} exceeded its ${options.timeoutMs} ms timeout`,
      detail,
    );
  }
}

function timedOutAtDeadline(cause: unknown, deadline: Deadline): boolean {
  return deadline.remaining() < POLL_INTERVAL_MS && asEngineError(cause)?.code === 'OPERATION_TIMEOUT';
}

export async function retryingObserve(options: {
  readonly capture: () => Promise<Observation>;
  readonly guard: (cause?: unknown) => void;
  readonly signal: AbortSignal;
}): Promise<Observation> {
  for (;;) {
    try {
      return await options.capture();
    } catch (cause) {
      options.guard(cause);
      const engineError = asEngineError(cause);
      if (engineError === undefined || !engineError.retryable) {
        throw cause;
      }
      await sleep(POLL_INTERVAL_MS, options.signal);
    }
  }
}

function phaseErrorCode(cause: unknown): string {
  if (isE2EError(cause)) return cause.code;
  const engineError = asEngineError(cause);
  if (engineError !== undefined) return engineError.code;
  return cause instanceof Error ? cause.name : 'ERROR';
}

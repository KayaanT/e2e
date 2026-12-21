import type { EngineCall } from '../engine/surface.ts';
import { timestamp } from '../internal/ids.ts';
import type { Deadline } from '../internal/time.ts';
import type { StepMetrics, StepModelInfo } from '../run/steps.ts';
import type { AgentErrorCode } from '../types.ts';
import { AgentError, isAgentError } from './error.ts';
import type { ExecutorModelCall, StepExecutor } from './executor.ts';
import type { AgentContext } from './invocation.ts';
import { boundedOperation, checkStepClock } from './phases.ts';
import { ModelUsage, reasoningField, tokenFields } from './usage.ts';

const MAX_TARGETED_ACTION_MS = 15_000;

export interface StepAccountingOptions {
  readonly api: string;
  readonly timeoutMs: number;
  readonly maxActions: number;
  readonly maxModelCalls: number;
  readonly contextBytes: number;
  readonly callSignal?: () => AbortSignal;
}

export class StepAccounting {
  readonly api: string;
  readonly timeoutMs: number;
  readonly maxActions: number;
  readonly maxModelCalls: number;
  readonly deadline: Deadline;
  private readonly callSignal: StepAccountingOptions['callSignal'];
  private readonly stepSignal: AbortSignal;
  readonly metrics: StepMetrics = {
    modelCalls: 0,
    actionSteps: 0,
    observationBytes: 0,
    contextBytes: 0,
    ledgerBytes: 0,
  };
  readonly usage = new ModelUsage();
  private readonly stepAbort = new AbortController();
  private firstHardStop: AgentError | undefined;
  private ended = false;
  private modelProvider: string | undefined;
  private modelId: string | undefined;
  private inReplay = false;

  constructor(
    private readonly runtime: AgentContext,
    options: StepAccountingOptions,
  ) {
    this.api = options.api;
    this.timeoutMs = options.timeoutMs;
    this.maxActions = options.maxActions;
    this.maxModelCalls = options.maxModelCalls;
    this.metrics.contextBytes = options.contextBytes;
    this.callSignal = options.callSignal;
    this.deadline = runtime.engine.deadline(options.timeoutMs);
    this.stepSignal = AbortSignal.any([runtime.engine.signal, this.stepAbort.signal]);
    runtime.steps.attachAgentDetails({ metrics: this.metrics });
  }

  get signal(): AbortSignal {
    return this.callSignal?.() ?? this.stepSignal;
  }

  get hardStop(): AgentError | undefined {
    return this.firstHardStop;
  }

  get closed(): boolean {
    return this.ended;
  }

  close(): void {
    this.ended = true;
  }

  remainingMs(): number {
    return this.deadline.remaining();
  }

  fatalize(error: AgentError): AgentError {
    this.firstHardStop ??= error;
    if (error.code !== 'STEP_BUDGET_EXHAUSTED' && !this.stepAbort.signal.aborted) {
      this.stepAbort.abort(this.firstHardStop);
    }
    return error;
  }

  checkpoint(cause?: unknown): void {
    if (this.firstHardStop !== undefined && this.stepAbort.signal.aborted) throw this.firstHardStop;
    try {
      checkStepClock({
        signal: this.runtime.engine.signal,
        deadline: this.deadline,
        api: this.api,
        timeoutMs: this.timeoutMs,
        ...(cause === undefined ? {} : { cause }),
      });
    } catch (error) {
      if (this.callSignal === undefined && isAgentError(error)) {
        this.fatalize(error);
      }
      throw error;
    }
  }

  reserveAction(): void {
    this.checkpoint();
    if (this.ended) throw new AgentError('CANCELLED', 'the step has ended');
    if (this.metrics.actionSteps >= this.maxActions) {
      throw this.fatalize(
        new AgentError('STEP_BUDGET_EXHAUSTED', `${this.api} exhausted its action budget of ${this.maxActions}`),
      );
    }
    this.metrics.actionSteps += 1;
  }

  recordModelCall(usage: ExecutorModelCall | undefined): void {
    if (this.ended) return;
    const tokens = this.usage.record(usage);
    if (usage?.provider !== undefined) this.modelProvider = usage.provider;
    if (usage?.modelId !== undefined) this.modelId = usage.modelId;
    this.runtime.steps.recordEvent({
      kind: 'model',
      startedAt: usage?.startedAt ?? timestamp(),
      durationMs: Math.max(0, Math.round(usage?.durationMs ?? 0)),
      status: 'passed',
      name: 'executor',
      count: tokens,
      ...tokenFields(usage),
      ...reasoningField(usage?.reasoning, this.runtime.redact),
    });
    this.runtime.debug?.record('agent.model', Math.max(0, Math.round(usage?.durationMs ?? 0)));
    this.countModelCall();
  }

  private countModelCall(): void {
    this.metrics.modelCalls += 1;
    if (this.metrics.modelCalls > this.maxModelCalls) {
      throw this.fatalize(
        new AgentError(
          'STEP_BUDGET_EXHAUSTED',
          `${this.api} exhausted its model-call budget of ${this.maxModelCalls}`,
        ),
      );
    }
  }

  operation(): EngineCall {
    return this.stamped(boundedOperation(this.runtime.engine, this.runtime.engine.actionTimeout, this.deadline));
  }

  actionOperation(): EngineCall {
    return this.stamped(
      boundedOperation(this.runtime.engine, Math.min(this.runtime.engine.actionTimeout, MAX_TARGETED_ACTION_MS), this.deadline),
    );
  }

  private stamped(operation: EngineCall): EngineCall {
    return this.inReplay ? { ...operation, origin: 'test' } : operation;
  }

  replaying(active: boolean): void {
    this.inReplay = active;
  }

  get replayingTrace(): boolean {
    return this.inReplay;
  }

  vouches(code: AgentErrorCode): boolean {
    if (this.firstHardStop?.code === code) return true;
    switch (code) {
      case 'CANCELLED':
        return this.runtime.engine.signal.aborted;
      case 'STEP_TIMEOUT':
        return this.deadline.expired();
      case 'STEP_BUDGET_EXHAUSTED':
        return this.metrics.actionSteps >= this.maxActions || this.metrics.modelCalls >= this.maxModelCalls;
      default:
        return false;
    }
  }

  modelInfo(executor: Pick<StepExecutor, 'name' | 'version'>): StepModelInfo | undefined {
    const calls = this.metrics.modelCalls;
    if (calls === 0) return undefined;
    const executorVersion = executor.version ?? '0';
    return this.usage.report(
      {
        provider: this.modelProvider ?? executor.name,
        model: this.modelId ?? executor.name,
        endpoint: 'provider-default',
        adapterVersion: `executor/${executor.name}@${executorVersion}`,
        policyVersion: `${executor.name}/${executorVersion}`,
      },
      calls,
    );
  }
}

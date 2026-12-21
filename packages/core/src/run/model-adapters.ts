import type { ModelAdapter } from '../agent/model/adapter.ts';
import { answeringExecutor, createExecutorJudge } from '../agent/model/executor-judge.ts';
import { createModelAdapter } from '../agent/model/sdk.ts';
import type { ExecutorAttempt } from '../agent/executor.ts';
import type { ResolvedAgentConfig, ResolvedModel } from '../config/agent.ts';
import { classifyError, type E2EError } from '../internal/errors.ts';

export class ModelAdapters {
  private readonly adapters = new Map<unknown, ModelAdapter>();
  private readonly checked = new Set<ResolvedAgentConfig>();
  private failure: E2EError | undefined;

  constructor(private readonly onFailure?: (error: E2EError) => void) {}

  readonly preflight = (agent: ResolvedAgentConfig, name: string, canReplay = false): void => {
    if (this.failure !== undefined) throw this.failure;
    if (this.checked.has(agent)) return;
    if (agent.model === undefined && (canReplay || agent.executor !== undefined)) return;
    try {
      this.build(agent.model, name);
      this.build(agent.judge, name);
      this.checked.add(agent);
    } catch (cause) {
      const failure = classifyError(cause);
      this.unservedModel(failure);
      throw failure;
    }
  };

  readonly unservedModel = (error: E2EError): void => {
    if (this.failure !== undefined || this.onFailure === undefined) return;
    this.failure = error;
    this.onFailure(error);
  };

  readonly judge = (agent: ResolvedAgentConfig, name: string, attempt: ExecutorAttempt): ModelAdapter => {
    const executor = answeringExecutor(agent);
    return executor === undefined ? this.build(agent.judge, name) : createExecutorJudge(executor, attempt);
  };

  readonly build = (model: ResolvedModel | undefined, name: string): ModelAdapter => {
    if (model === undefined) return createModelAdapter(model, name);
    const key = modelKey(model);
    let adapter = this.adapters.get(key);
    if (adapter === undefined) {
      adapter = createModelAdapter(model);
      this.adapters.set(key, adapter);
    }
    return adapter;
  };
}

function modelKey(model: ResolvedModel): unknown {
  return model.model;
}

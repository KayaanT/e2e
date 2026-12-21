import { writeScreenshot } from '../run/artifacts.ts';
import { ActionDispatcher, type ActionDispatcherOptions, type ToolReplay } from './action-dispatcher.ts';
import type { ExecutorBudgets, StepExecutorContext } from './executor.ts';
import type { AgentContext } from './invocation.ts';
import { tokenUpperBound } from './model/adapter.ts';
import { realmSlot } from '../internal/realm-slot.ts';
import { ObservationFeed, type ObservationFeedOptions } from './observation-feed.ts';
import { OperationQueue } from '../internal/operation-queue.ts';
import { StepAccounting, type StepAccountingOptions } from './step-accounting.ts';

type StepExecutionOptions = {
  readonly accounting: StepAccountingOptions;
  readonly observation: Omit<ObservationFeedOptions, 'instructionBytes'>;
  readonly actions: ActionDispatcherOptions;
};

export type StepExecutionBindings = Pick<StepExecutorContext, 'budgets' | 'observe' | 'actions' | 'attachScreenshot'>;

type ToolRunner = <T>(call: Parameters<ActionDispatcher['runTool']>[0], body: () => Promise<T>) => Promise<T>;

const toolRunners = realmSlot<ToolRunner>('e2e.tool-runner.v1');

export function runProjectTool<T>(
  budgets: Pick<ExecutorBudgets, 'runTool'>,
  call: { readonly name: string; readonly mutates: boolean; readonly replay?: ToolReplay },
  body: () => Promise<T>,
): Promise<T> {
  const runTool = toolRunners.get(budgets);
  const { name, mutates, replay } = call;
  return runTool === undefined || replay === undefined ? budgets.runTool({ name, mutates }, body) : runTool({ name, mutates, replay }, body);
}

export const toolGaps = realmSlot<(name: string) => void>('e2e.tool-gap.v1');

export type StepExecution = {
  accounting: StepAccounting;
  feed: ObservationFeed;
  bindings: StepExecutionBindings;
  cutToolCalls: () => void;
};

export function createStepExecution(runtime: AgentContext, options: StepExecutionOptions): StepExecution {
  const accounting = new StepAccounting(runtime, options.accounting);
  const queue = new OperationQueue();
  const feed = new ObservationFeed(runtime, accounting, queue, {
    ...options.observation,
    instructionBytes:
      tokenUpperBound(options.actions.instruction) +
      (options.actions.params === undefined ? 0 : tokenUpperBound(JSON.stringify(options.actions.params))),
  });
  const dispatcher = new ActionDispatcher(runtime, accounting, feed, queue, options.actions);
  const runTool: ToolRunner = (call, body) => dispatcher.runTool(call, body);
  const bindings: StepExecutionBindings = {
    budgets: {
      maxActions: accounting.maxActions,
      maxModelCalls: accounting.maxModelCalls,
      actionsUsed: () => accounting.metrics.actionSteps,
      remainingMs: () => accounting.remainingMs(),
      recordModelCall: (usage) => accounting.recordModelCall(usage),
      runTool: (call, body) => runTool({ name: call.name, mutates: call.mutates }, body),
    },
    observe: (observeOptions) => feed.observe(observeOptions),
    actions: dispatcher.actions,
    attachScreenshot: async (pixels, label) => {
      const name = await writeScreenshot(runtime.artifacts.dir, label, pixels.data);
      const id = runtime.artifacts.register('screenshot', name);
      runtime.steps.attachArtifact(id);
      return id;
    },
  };
  toolRunners.set(bindings.budgets, runTool);
  toolGaps.set(bindings.budgets, (name) => {
    if (!accounting.replayingTrace) options.actions.trace()?.recordGap(name);
  });
  return { accounting, feed, bindings, cutToolCalls: () => dispatcher.cutToolCalls() };
}

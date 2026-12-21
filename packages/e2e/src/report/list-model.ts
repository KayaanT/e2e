import type { ResultStatus } from '../run/records.ts';
import type { RecordedModel } from '@e2e-dev/core/lib/cache/trace';
import type { SerializedError } from '@e2e-dev/core/lib/internal/errors';
import type { RunEventOf } from '../run/events.ts';
import type { StepActivity, StepEvent, StepKind } from '@e2e-dev/core/lib/run/steps';
import type { StepProgress } from '../run/records.ts';
import type { AiUsage } from './format.ts';

export type ShownEvent = StepEvent & { readonly kind: 'model' | 'engine' };

export function isShownEvent(event: StepEvent): event is ShownEvent {
  return event.kind === 'model' || event.kind === 'engine';
}

export interface StepCall {
  readonly api: string;
  readonly label: string;
  readonly actor: string | undefined;
  readonly kind: StepKind;
  readonly path: readonly number[] | undefined;
  readonly groups: readonly string[];
}

export interface CurrentStep extends StepCall {
  readonly events: ShownEvent[];
  replaying: boolean;
  activity: StepActivity | undefined;
}

export function currentStep(test: RunningTest): CurrentStep | undefined {
  const attempt = test.attemptIndex ?? 0;
  let last: CurrentStep | undefined;
  for (const step of test.open.values()) {
    if (step.kind !== 'step' && (step.path === undefined || step.path[0] === attempt)) last = step;
  }
  return last;
}

export type StepOutcome = Pick<Extract<StepProgress, { phase: 'end' }>, 'status' | 'durationMs' | 'modelCalls' | 'cache'>;

export function stepOutcome(progress: Extract<StepProgress, { phase: 'end' }>): StepOutcome {
  const { status, durationMs, modelCalls, cache } = progress;
  return { status, durationMs, modelCalls, ...(cache === undefined ? {} : { cache }) };
}

export interface ListedStep extends StepCall {
  readonly outcome: StepOutcome | undefined;
}

export function listsUnderTest(kind: StepKind): boolean {
  return kind === 'agent' || kind === 'step';
}

export function printsAtEnd(kind: StepKind): boolean {
  return kind === 'agent';
}

export function recordedSteps(steps: readonly ListedStep[]): ListedStep[] {
  const own = (step: ListedStep): boolean => step.kind !== 'step' || step.outcome?.status !== 'passed';
  const kept = steps.filter(own);
  const around = (group: ListedStep, step: ListedStep): boolean =>
    group.path !== undefined && step.path !== undefined && group.path.length < step.path.length && group.path.every((index, at) => index === step.path![at]);
  return steps.filter((step) => own(step) || kept.some((inside) => around(step, inside)));
}

function comparePaths(a: readonly number[], b: readonly number[]): number {
  for (let at = 0; at < a.length && at < b.length; at += 1) {
    if (a[at] !== b[at]) return a[at]! - b[at]!;
  }
  return a.length - b.length;
}

export function listStep(steps: ListedStep[], step: ListedStep): void {
  const { path } = step;
  const at = path === undefined ? -1 : steps.findIndex((listed) => listed.path !== undefined && comparePaths(listed.path, path) >= 0);
  if (at === -1 || path === undefined) steps.push(step);
  else steps.splice(at, comparePaths(steps[at]!.path!, path) === 0 ? 1 : 0, step);
}

export interface RunningTest {
  readonly group: FileGroup;
  readonly serialId: string | undefined;
  readonly agent: string | undefined;
  readonly repeat: number | undefined;
  readonly title: string;
  readonly startedMs: number;
  executing: boolean;
  readonly open: Map<string, CurrentStep>;
  attemptIndex: number | undefined;
  readonly steps: ListedStep[];
  readonly ran: ListedStep[] | undefined;
}

export interface PausedTest {
  readonly test: RunningTest;
  readonly event: RunEventOf<'paused'>;
}

export interface ConfiguredModel {
  readonly label: string;
  readonly agent: string;
}

export interface ReplayNotice {
  readonly api: string;
  readonly label: string;
  readonly source: RecordedModel;
}

export interface TestLine {
  readonly title: string;
  readonly declarationIndex: number;
  readonly status: ResultStatus;
  readonly durationMs: number;
  readonly usage: AiUsage;
  readonly firstErrorLine: string | undefined;
  readonly skipReason: string | undefined;
  readonly expectedFailure?: { readonly reason: string; readonly errorLine: string } | undefined;
  readonly cleanupErrors: readonly SerializedError[];
  readonly steps: readonly ListedStep[];
  readonly replays: readonly ReplayNotice[];
}

export interface FileGroup {
  readonly file: string;
  readonly target: string;
  planned: number | undefined;
  readonly lines: TestLine[];
  printed: boolean;
}

export interface SetupInFlight {
  readonly verb: string;
  readonly subject: string;
  readonly startedMs: number;
}

import path from 'node:path';
import type { Collection } from '../collect/collect.ts';
import { testIdentity } from '../collect/collect.ts';
import type { Selection, TestTargetPair } from '../collect/select.ts';
import type { SkipInfo } from './records.ts';
import type { ResolvedTarget } from '../config/project.ts';
import type { SerializedError } from '@e2e-dev/core/lib/internal/errors';
import type { AttemptRecord, ResultRecord, ResultStatus } from './records.ts';
import type { WirePair } from './worker/protocol.ts';

export interface WorkUnit {
  readonly id: string;
  readonly kind: 'setup' | 'file';
  readonly targetName: string;
  readonly file: string;
  readonly absolutePath: string;
  readonly pairs: readonly TestTargetPair[];
  readonly share: number;
  readonly split: boolean;
}

export interface TargetWorkPlan {
  readonly target: ResolvedTarget;
  readonly setupUnits: readonly WorkUnit[];
  readonly fileUnits: readonly WorkUnit[];
  readonly immediate: readonly TestTargetPair[];
  readonly workers?: number;
}

export function buildWorkPlans(
  selection: Selection,
  collection: Collection,
  projectRoot: string,
  workers: number,
  inMemoryFile?: string,
): TargetWorkPlan[] {
  return selection.perTarget.map(({ target, pairs }) => {
    const parallelism = workers;
    const setupUnits: WorkUnit[] = [];
    const runnableByFile = new Map<string, TestTargetPair[]>();
    const immediate: TestTargetPair[] = [];
    for (const pair of pairs) {
      if (pair.test.kind === 'setup') {
        if (pair.disposition !== 'run') continue;
        setupUnits.push({
          id: `setup::${target.name}::${pair.test.id}`,
          kind: 'setup',
          targetName: target.name,
          file: pair.test.file,
          absolutePath: path.resolve(projectRoot, pair.test.file),
          pairs: [pair],
          share: 1,
          split: false,
        });
      } else if (pair.disposition !== 'run') {
        immediate.push(pair);
      } else {
        const bucket = runnableByFile.get(pair.test.file);
        if (bucket === undefined) runnableByFile.set(pair.test.file, [pair]);
        else bucket.push(pair);
      }
    }

    const fileUnits: WorkUnit[] = [];
    for (const file of collection.files) {
      const filePairs = runnableByFile.get(file.file);
      if (filePairs === undefined) continue;
      for (const unit of unitsOfFile(target, file, filePairs, parallelism, file.file === inMemoryFile)) fileUnits.push(unit);
    }

    return { target, setupUnits, fileUnits, immediate };
  });
}

function unitsOfFile(
  target: ResolvedTarget,
  file: Pick<WorkUnit, 'file' | 'absolutePath'>,
  pairs: readonly TestTargetPair[],
  parallelism: number,
  whole = false,
): WorkUnit[] {
  const ordered = pairs.toSorted((a, b) => a.test.declarationIndex - b.test.declarationIndex);
  const id = `file::${target.name}::${file.file}`;
  const cut = whole ? [ordered] : splitFile(ordered, target.fullyParallel, parallelism);
  return cut.map((unitPairs, index) => ({
    id: index === 0 ? id : `${id}::${index}`,
    kind: 'file',
    targetName: target.name,
    file: file.file,
    absolutePath: file.absolutePath,
    pairs: unitPairs,
    share: unitPairs.length / ordered.length,
    split: cut.length > 1,
  }));
}

export function withWorkerCap(plan: TargetWorkPlan, workers: number): TargetWorkPlan {
  const byFile = new Map<string, WorkUnit[]>();
  for (const unit of plan.fileUnits) {
    const units = byFile.get(unit.file);
    if (units === undefined) byFile.set(unit.file, [unit]);
    else units.push(unit);
  }
  const fileUnits = [...byFile.values()].flatMap((units) =>
    units.length === 1 ? units : unitsOfFile(plan.target, units[0]!, units.flatMap((unit) => unit.pairs), workers),
  );
  return { ...plan, workers, fileUnits };
}

function splitFile(pairs: readonly TestTargetPair[], fullyParallel: boolean, parallelism: number): TestTargetPair[][] {
  const inOrder: TestTargetPair[] = [];
  const scopes = new Map<string, TestTargetPair[]>();
  const alone = new Map<string, TestTargetPair[]>();
  const hooked = new Map<string, Map<string, TestTargetPair[]>>();
  for (const pair of pairs) {
    const { declared, ordered, suiteHooks } = pair.test.parallel;
    if (!(declared || fullyParallel) || ordered === 'file') {inOrder.push(pair);}
    else if (ordered !== undefined) {gather(scopes, agentKey(ordered, pair.agent), pair);}
    else if (suiteHooks) {
      let tests = hooked.get(pair.agent);
      if (tests === undefined) hooked.set(pair.agent, (tests = new Map<string, TestTargetPair[]>()));
      gather(tests, pair.test.id, pair);
    } else {gather(alone, agentKey(pair.test.id, pair.agent), pair);}
  }
  const sharing: TestTargetPair[][] = [];
  for (const tests of hooked.values()) {
    for (const batch of evenBatches([...tests.values()], parallelism)) sharing.push(batch.flat());
  }
  const split = [...scopes.values(), ...alone.values(), ...sharing].toSorted((a, b) => a[0]!.test.declarationIndex - b[0]!.test.declarationIndex);
  return inOrder.length === 0 ? split : [inOrder, ...split];
}

function agentKey(id: string, agent: string): string {
  return `${id}\u0000${agent}`;
}

function gather(groups: Map<string, TestTargetPair[]>, key: string, pair: TestTargetPair): void {
  const group = groups.get(key);
  if (group === undefined) groups.set(key, [pair]);
  else group.push(pair);
}

function evenBatches<Item>(items: readonly Item[], count: number): Item[][] {
  const batches: Item[][] = [];
  const total = Math.min(items.length, Math.max(1, count));
  let start = 0;
  for (let index = 0; index < total; index += 1) {
    const size = Math.ceil((items.length - start) / (total - index));
    batches.push(items.slice(start, start + size));
    start += size;
  }
  return batches;
}

export interface WorkOrder {
  readonly relevanceOf: (testId: string) => number;
  readonly durationOf: (targetName: string, file: string) => number | undefined;
}

const RELEVANCE_EDGES: readonly number[] = [0.25, 0.5, 0.75];

export function relevanceBand(score: number): number {
  return RELEVANCE_EDGES.filter((edge) => score >= edge).length;
}

export function orderWorkPlans(plans: readonly TargetWorkPlan[], { relevanceOf, durationOf }: WorkOrder): TargetWorkPlan[] {
  const ranked = plans.map((plan) => {
    const units = plan.fileUnits
      .map((unit) => ({
        unit,
        band: unit.pairs.reduce((best, pair) => Math.max(best, relevanceBand(relevanceOf(pair.test.id))), 0),
        duration: (durationOf(unit.targetName, unit.file) ?? Number.POSITIVE_INFINITY) * unit.share,
      }))
      .toSorted((a, b) => {
        const longer = b.duration - a.duration;
        return b.band - a.band || (Number.isNaN(longer) ? 0 : longer);
      });
    return { plan: { ...plan, fileUnits: units.map(({ unit }) => unit) }, band: units[0]?.band ?? 0 };
  });
  return ranked.toSorted((a, b) => b.band - a.band).map(({ plan }) => plan);
}

export function plannedSlots(plan: TargetWorkPlan, runWorkers: number): number {
  const units = plan.setupUnits.length + plan.fileUnits.length;
  return Math.min(runWorkers, units);
}

export function setupFailedSkip(session: string, setupTestId: string): SkipInfo {
  return {
    cause: 'setup-failed',
    reason: `setup for session "${session}" failed`,
    relatedId: setupTestId,
  };
}

export const INTERRUPTED_BEFORE_START: SkipInfo = {
  cause: 'infrastructure-unavailable',
  reason: 'run interrupted before execution',
};

export function countsTowardFailureLimit(status: ResultRecord['status']): boolean {
  return status === 'failed' || status === 'timed-out';
}

export function failureLimitSkip(failures: number, limit: number): SkipInfo {
  return {
    cause: 'failure-limit',
    reason: `run stopped after ${failures} ${failures === 1 ? 'failure' : 'failures'} (--max-failures ${limit})`,
  };
}

export interface TimeLimit {
  readonly ms: number;
  readonly source: '--max-duration' | 'maxDuration';
}

export function timeLimitSkip(limit: TimeLimit): SkipInfo {
  return {
    cause: 'time-limit',
    reason: `run stopped at its time limit of ${limit.ms} ms (${limit.source})`,
  };
}

export function interruptedSkip(signal: AbortSignal, fallback: SkipInfo = INTERRUPTED_BEFORE_START): SkipInfo {
  const reason: unknown = signal.reason;
  return isSkipInfo(reason) ? reason : fallback;
}

export function interruptedInPhase(signal: AbortSignal, phase: string): string {
  const reason: unknown = signal.reason;
  const message = `run interrupted in phase ${phase}`;
  return isSkipInfo(reason) ? `${message}: ${reason.reason}` : message;
}

function isSkipInfo(value: unknown): value is SkipInfo {
  return typeof value === 'object' && value !== null && typeof (value as SkipInfo).cause === 'string' && typeof (value as SkipInfo).reason === 'string';
}

export function pairResult(
  pair: TestTargetPair,
  fields: Omit<ResultRecord, 'test' | 'target' | 'agent' | 'repeat'>,
): ResultRecord {
  return { test: testIdentity(pair.test), target: pair.target, agent: pair.agent, repeat: pair.repeat, ...fields };
}

export function unitResult(
  pair: TestTargetPair,
  finalStatus: ResultStatus,
  attempts: AttemptRecord[],
  hookFailure: Pick<SerializedError, 'message'> | undefined,
): ResultRecord {
  if (hookFailure !== undefined && attempts.length === 0) {
    return pairResult(pair, { status: 'skipped', selected: true, skip: { cause: 'hook-failed', reason: hookFailure.message }, attempts: [] });
  }
  const last = attempts.at(-1);
  return pairResult(pair, { status: finalStatus, selected: true, attempts, ...(last?.status === 'skipped' ? { skip: last.skip } : {}) });
}

export function pairKey(testId: string, agent: string, repeat: number): string {
  return `${testId}\u0000${agent}\u0000${repeat}`;
}

export function nonRunResult(pair: TestTargetPair): ResultRecord {
  if (pair.disposition === 'skip') {
    return pairResult(pair, { status: 'skipped', selected: true, skip: pair.skip, attempts: [] });
  }
  return pairResult(pair, {
    status: 'skipped',
    selected: false,
    skip: pair.skip ?? { cause: 'filtered', reason: 'not selected' },
    attempts: [],
  });
}

export function unstartedResult(pair: TestTargetPair, skip: SkipInfo): ResultRecord {
  return pairResult(pair, {
    status: 'skipped',
    selected: pair.disposition === 'run',
    skip,
    attempts: [],
  });
}

export function disappearedResult(pair: WirePair, target: ResolvedTarget): ResultRecord {
  return { test: pair.test, target, agent: pair.agent, repeat: pair.repeat, status: 'failed', selected: true, attempts: [] };
}

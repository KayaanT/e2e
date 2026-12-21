export interface RepeatRun {
  readonly repeat: number;
  readonly status: string;
  readonly code?: string | undefined;
}

export interface RepeatGroup {
  readonly label: string;
  readonly runs: readonly RepeatRun[];
  readonly passed: number;
  readonly unstable: boolean;
}

const UNDECIDED = new Set(['interrupted', 'skipped']);

export function repeatGroups<T>(
  items: readonly T[],
  describe: (item: T) => { readonly key: string; readonly label: string; readonly run: RepeatRun },
): RepeatGroup[] {
  const groups = new Map<string, { label: string; runs: RepeatRun[] }>();
  for (const item of items) {
    const { key, label, run } = describe(item);
    const group = groups.get(key) ?? { label, runs: [] };
    group.runs.push(run);
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((group) => group.runs.length > 1 && group.runs.some((run) => run.status !== 'skipped'))
    .map((group) => {
      const runs = group.runs.toSorted((a, b) => a.repeat - b.repeat);
      return {
        label: group.label,
        runs,
        passed: runs.filter((run) => run.status === 'passed').length,
        unstable: runs.some((run) => run.status !== 'passed' && !UNDECIDED.has(run.status)),
      };
    });
}

export function repeatSummary(groups: readonly RepeatGroup[]): string {
  const stable = groups.filter((group) => group.passed === group.runs.length).length;
  const runs = Math.max(...groups.map((group) => group.runs.length));
  return `${stable} of ${groups.length} test${groups.length === 1 ? '' : 's'} passed all ${runs} runs`;
}

function outcomeOf(run: RepeatRun): string {
  if (run.status === 'flaky') return run.code === undefined ? 'flaky' : `flaky (${run.code})`;
  if (UNDECIDED.has(run.status)) return run.status;
  return run.code ?? run.status;
}

export function repeatLine(group: RepeatGroup): string {
  const misses = group.runs
    .filter((run) => run.status !== 'passed')
    .map((run) => `repeat ${run.repeat} ${outcomeOf(run)}`);
  return [`${group.passed}/${group.runs.length} passed`, ...misses].join(' · ');
}

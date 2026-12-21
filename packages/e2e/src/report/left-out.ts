import type { SkipInfo } from '../run/records.ts';

export function leftOutTests(results: Iterable<{ readonly testId: string; readonly skip?: SkipInfo | undefined }>): Map<string, number> {
  const tests = new Map<string, Set<string>>();
  for (const result of results) {
    const filter = result.skip?.filter;
    if (filter !== undefined) tests.set(filter, (tests.get(filter) ?? new Set<string>()).add(result.testId));
  }
  return new Map([...tests].map(([filter, ids]) => [filter, ids.size]));
}

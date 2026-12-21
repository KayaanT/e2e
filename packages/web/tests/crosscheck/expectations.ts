import { readFileSync, writeFileSync } from 'node:fs';
import type { Disagreement } from './crosscheck.ts';

export const TODO_REASON = 'TODO: say why this disagreement is kept, or fix it';

const SEPARATOR = ' | ';

export function keyOf(page: string, disagreement: Disagreement): string {
  return [
    page,
    `${disagreement.oracle} ${disagreement.field}`,
    disagreement.node,
    `ours ${disagreement.ours}`,
    `theirs ${disagreement.theirs}`,
  ].join(SEPARATOR).replaceAll('\n', ' ');
}

export function readExpectations(file: string): Map<string, string> {
  const expected = new Map<string, string>();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const cut = line.lastIndexOf(SEPARATOR);
    expected.set(line.slice(0, cut), line.slice(cut + SEPARATOR.length));
  }
  return expected;
}

export function diffExpectations(
  expected: ReadonlyMap<string, string>,
  seen: ReadonlySet<string>,
  pages: ReadonlySet<string>,
): { unexpected: string[]; stale: string[] } {
  const pageOf = (key: string) => key.slice(0, key.indexOf(SEPARATOR));
  return {
    unexpected: [...seen].filter((key) => !expected.has(key)).toSorted(),
    stale: [...expected.keys()].filter((key) => pages.has(pageOf(key)) && !seen.has(key)).toSorted(),
  };
}

export function writeExpectations(
  file: string,
  header: string,
  expected: ReadonlyMap<string, string>,
  seen: ReadonlySet<string>,
  pages: ReadonlySet<string>,
): void {
  const pageOf = (key: string) => key.slice(0, key.indexOf(SEPARATOR));
  const lines = new Map<string, string>();
  for (const [key, reason] of expected) if (!pages.has(pageOf(key))) lines.set(key, reason);
  for (const key of seen) lines.set(key, expected.get(key) ?? TODO_REASON);
  const body = [...lines].toSorted(([a], [b]) => {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }).map(([key, reason]) => `${key}${SEPARATOR}${reason}`);
  writeFileSync(file, `${header}\n${body.join('\n')}\n`);
}

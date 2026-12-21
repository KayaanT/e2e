import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './public-packages.ts';

const EXAMPLES_DIR = 'docs/examples';

export function exampleFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(REPO_ROOT, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts') || entry.name.endsWith('.js')) files.push(path);
    }
  };
  walk(EXAMPLES_DIR);
  return files.toSorted();
}

export function unmappedExamples(mapped: Iterable<string>): string[] {
  const known = new Set(mapped);
  return exampleFiles().filter((file) => !known.has(file));
}

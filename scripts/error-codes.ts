import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { REPO_ROOT, publicPackages } from './public-packages.ts';

export function sourceRoots(): string[] {
  return publicPackages()
    .map(({ path }) => `${relative(REPO_ROOT, dirname(path)).split('\\').join('/')}/src`)
    .filter((dir) => existsSync(join(REPO_ROOT, dir)))
    .toSorted();
}

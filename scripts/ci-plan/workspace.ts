import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkspacePackage } from './plan.ts';

interface Manifest {
  readonly name?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

export function workspaceGlobs(yaml: string): string[] {
  const block = /^packages:\n((?:[ \t]*(?:-.*|#.*)?\n)*)/mu.exec(yaml)?.[1];
  if (block === undefined) throw new Error('pnpm-workspace.yaml has no packages list');
  return [...block.matchAll(/^[ \t]*-[ \t]*['"]?([^'"#\s]+)['"]?/gmu)].map((match) => match[1]!);
}

function expand(root: string, glob: string): string[] {
  let dirs = [''];
  for (const segment of glob.split('/')) {
    dirs = dirs.flatMap((dir) => {
      if (segment !== '*') return [dir === '' ? segment : `${dir}/${segment}`];
      const absolute = join(root, dir);
      if (!existsSync(absolute)) return [];
      return readdirSync(absolute, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules')
        .map((entry) => (dir === '' ? entry.name : `${dir}/${entry.name}`));
    });
  }
  return dirs;
}

export function readWorkspace(root: string): WorkspacePackage[] {
  const globs = workspaceGlobs(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'));
  const manifests = globs
    .flatMap((glob) => expand(root, glob))
    .filter((dir) => existsSync(join(root, dir, 'package.json')))
    .map((dir) => ({ dir, manifest: JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')) as Manifest }));
  const names = new Set(manifests.flatMap(({ manifest }) => (manifest.name === undefined ? [] : [manifest.name])));
  const internal = (...ranges: (Readonly<Record<string, string>> | undefined)[]): string[] =>
    [...new Set(ranges.flatMap((range) => Object.keys(range ?? {})))].filter((name) => names.has(name)).toSorted();
  return manifests.map(({ dir, manifest }) => {
    if (manifest.name === undefined) throw new Error(`${dir}/package.json has no name`);
    return {
      name: manifest.name,
      dir,
      runtime: internal(manifest.dependencies, manifest.peerDependencies, manifest.optionalDependencies),
      dev: internal(manifest.devDependencies),
    };
  });
}

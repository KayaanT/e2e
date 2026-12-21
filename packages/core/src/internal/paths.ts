import { lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

const MAX_LINK_HOPS = 40;

export function realpathOfExisting(target: string): string {
  return resolveThroughLinks(target, 0, { realpath: realpathSync, strict: false });
}

export function onDiskPath(target: string): string {
  return resolveThroughLinks(target, 0, { realpath: nativeRealpath, strict: false });
}

function nativeRealpath(existing: string): string {
  try {
    return realpathSync.native(existing);
  } catch {
    return realpathSync(existing);
  }
}

function openableRealpath(existing: string): string {
  statSync(existing);
  return nativeRealpath(existing);
}

interface LinkResolver {
  readonly realpath: (value: string) => string;
  readonly strict: boolean;
}

function resolveThroughLinks(target: string, hops: number, resolver: LinkResolver): string {
  const tail: string[] = [];
  let current = target;
  for (;;) {
    try {
      return path.join(resolver.realpath(current), ...tail);
    } catch {
      const pointsAt = hops < MAX_LINK_HOPS ? danglingLinkTarget(current, resolver) : undefined;
      if (pointsAt !== undefined) return resolveThroughLinks(path.join(pointsAt, ...tail), hops + 1, resolver);
      const parent = path.dirname(current);
      if (parent === current) return target;
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

function danglingLinkTarget(entry: string, { realpath, strict }: LinkResolver): string | undefined {
  try {
    if (!lstatSync(entry).isSymbolicLink()) return undefined;
    const text = readlinkSync(entry);
    if (strict && (text.endsWith('/') || (path.sep === '\\' && text.endsWith('\\')))) return undefined;
    const root = path.parse(text).root;
    let current = root === '' ? realpath(path.dirname(entry)) : path.resolve(root);
    for (const segment of text.slice(root.length).split(path.sep === '\\' ? /[\\/]+/ : '/')) {
      if (segment === '') continue;
      if (segment !== '.' && segment !== '..') {
        current = path.join(current, segment);
        continue;
      }
      let real = current;
      try {
        real = realDirectory(current, realpath);
      } catch (cause) {
        if (strict) throw cause;
      }
      if (segment === '..') current = path.dirname(real);
    }
    return current;
  } catch {
    return undefined;
  }
}

function realDirectory(target: string, realpath: (value: string) => string): string {
  const real = realpath(target);
  if (!statSync(real).isDirectory()) throw new Error(`${real} is not a directory`);
  return real;
}

export function relativeToProjectRoot(projectRoot: string, target: string): string | undefined {
  return strictlyRelative(path.relative(realpathOfExisting(projectRoot), realpathOfExisting(target)));
}

export function joinInside(directory: string, relative: string): string | undefined {
  if (relative.includes('\0') || path.parse(relative).root !== '' || strictlyRelative(path.normalize(relative)) === undefined) return undefined;
  const joined = path.join(directory, relative);
  return relativeToProjectRoot(directory, path.resolve(joined)) === undefined ? undefined : joined;
}

export function projectEntry(projectRoot: string, target: string): { readonly onDisk: string; readonly relative: string } | 'outside' | 'hidden' | 'unresolvable' {
  const root = onDiskPath(projectRoot);
  const onDisk = resolveThroughLinks(target, 0, { realpath: openableRealpath, strict: true });
  const relative = strictlyRelative(path.relative(root, onDisk));
  if (relative === undefined) return 'outside';
  if (keepsLink(root, relative)) return 'unresolvable';
  return relative.split(path.sep).some((segment) => segment.startsWith('.')) ? 'hidden' : { onDisk, relative };
}

function keepsLink(root: string, relative: string): boolean {
  let current = root;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    try {
      if (lstatSync(current).isSymbolicLink()) return true;
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      return code !== 'ENOENT' && code !== 'ENOTDIR';
    }
  }
  return false;
}

export function isStrictlyInside(directory: string, target: string): boolean {
  return strictlyRelative(path.relative(directory, target)) !== undefined;
}

function strictlyRelative(relative: string): string | undefined {
  const inside = relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  return inside ? relative : undefined;
}

export function displayPath(projectRoot: string, target: string): string {
  return (relativeToProjectRoot(projectRoot, target) ?? target).split(path.sep).join('/');
}

export function insideProjectRoot(projectRoot: string, target: string): boolean {
  return relativeToProjectRoot(projectRoot, target) !== undefined;
}

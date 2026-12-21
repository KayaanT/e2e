import { readdirSync } from 'node:fs';
import path from 'node:path';
import { ConfigurationError } from './errors.ts';
import { escapeRegexpChar } from './regexp.ts';

interface CompiledGlob {
  readonly segments: readonly GlobSegment[];
}

type GlobSegment =
  | { kind: 'globstar' }
  | { kind: 'literal'; name: string }
  | { kind: 'wildcard'; regexp: RegExp; allowsDot: boolean };

export const GLOB_SYNTAX = /[*?{}[\]]|[+@!]\(/;

export function compileGlob(pattern: string): CompiledGlob {
  if (pattern.length === 0) throw invalidGlob('empty glob pattern');
  if (pattern.includes('\\')) throw invalidGlob(`globs use "/" as the separator on every OS: ${pattern}`);
  if (/[{}]/.test(pattern)) {
    throw invalidGlob(`brace expansion is unsupported, list one glob per alternative: ${pattern}`);
  }
  if (/[[\]]/.test(pattern)) {
    throw invalidGlob(`character classes are unsupported, use ? or list one glob per alternative: ${pattern}`);
  }
  if (/[?*+@!]\(/.test(pattern)) {
    throw invalidGlob(`extglobs are unsupported, list one glob per alternative: ${pattern}`);
  }
  if (path.posix.isAbsolute(pattern) || path.win32.isAbsolute(pattern)) {
    throw invalidGlob(`globs are relative to the project root, not absolute: ${pattern}`);
  }
  const written = pattern.split('/');
  const parts = written.filter((segment) => segment !== '' && segment !== '.');
  if (parts.length === 0) {
    throw invalidGlob(`"${pattern}" is the project root, not a file pattern; add one such as **/*.e2e.ts`);
  }
  const last = written.at(-1);
  if (last === '' || last === '.') {
    throw invalidGlob(
      `a glob names files, so it cannot end with "${last === '' ? '/' : '.'}": ${pattern}; add a file pattern such as *.e2e.ts`,
    );
  }
  if (parts[0]!.startsWith('!')) {
    throw invalidGlob(`a "!" exclusion is written once, at the very start of a tests entry: ${pattern}`);
  }
  if (parts.includes('..')) {
    throw invalidGlob(`a ".." segment is not resolved in a glob: ${pattern}; write the path from the project root`);
  }
  return { segments: parts.map((segment) => compileSegment(segment, pattern)) };
}

export interface CompiledGlobList {
  readonly include: readonly CompiledGlob[];
  readonly exclude: readonly CompiledGlob[];
}

export function compileGlobList(patterns: readonly string[]): CompiledGlobList {
  const include: CompiledGlob[] = [];
  const exclude: CompiledGlob[] = [];
  for (const pattern of patterns) {
    if (!pattern.startsWith('!')) {
      include.push(compileGlob(pattern));
      continue;
    }
    if (pattern === '!') throw invalidGlob('"!" excludes nothing; write the glob to exclude after it, such as !tests/wip/**');
    exclude.push(compileGlob(pattern.slice(1)));
  }
  return { include, exclude };
}

function invalidGlob(message: string): ConfigurationError {
  return new ConfigurationError('INVALID_GLOB', message);
}

const WILDCARD = /[*?]/;

function compileSegment(segment: string, pattern: string): GlobSegment {
  if (segment === '**') return { kind: 'globstar' };
  if (segment.includes('**')) throw invalidGlob(`'**' must be a complete path segment: ${pattern}`);
  if (!WILDCARD.test(segment)) return { kind: 'literal', name: segment };
  let source = '^';
  for (const ch of segment) {
    if (ch === '*') source += '[^/]*';
    else if (ch === '?') source += '[^/]';
    else source += escapeRegexpChar(ch);
  }
  return { kind: 'wildcard', regexp: new RegExp(`${source}$`, 'u'), allowsDot: segment.startsWith('.') };
}

export function literalPrefix(glob: CompiledGlob): string[] {
  const names: string[] = [];
  for (const segment of glob.segments) {
    if (segment.kind !== 'literal') break;
    names.push(segment.name);
  }
  return names;
}

type States = ReadonlySet<number>;

function initialStates(segments: readonly GlobSegment[]): States {
  return pastGlobstars(segments, new Set([0]));
}

function pastGlobstars(segments: readonly GlobSegment[], states: Set<number>): Set<number> {
  for (const index of states) {
    if (segments[index]?.kind === 'globstar') states.add(index + 1);
  }
  return states;
}

function advance(segments: readonly GlobSegment[], states: States, part: string): States {
  const next = new Set<number>();
  const dot = part.startsWith('.');
  for (const index of states) {
    const segment = segments[index];
    if (segment === undefined) continue;
    switch (segment.kind) {
      case 'globstar':
        if (!dot) next.add(index);
        break;
      case 'literal':
        if (part === segment.name) next.add(index + 1);
        break;
      case 'wildcard':
        if ((segment.allowsDot || !dot) && segment.regexp.test(part)) next.add(index + 1);
        break;
    }
  }
  return pastGlobstars(segments, next);
}

function isMatch(glob: CompiledGlob, states: States): boolean {
  return states.has(glob.segments.length);
}

function canMatchBeneath(glob: CompiledGlob, states: States): boolean {
  for (const index of states) {
    if (index < glob.segments.length) return true;
  }
  return false;
}

function matchesAllBeneath(glob: CompiledGlob, states: States): boolean {
  const last = glob.segments.length - 1;
  return glob.segments[last]?.kind === 'globstar' && states.has(last);
}

function reachesDotBeneath(glob: CompiledGlob, states: States): boolean {
  for (const index of states) {
    for (const segment of glob.segments.slice(index)) {
      if (segment.kind === 'literal' ? segment.name.startsWith('.') : segment.kind === 'wildcard' && segment.allowsDot) return true;
    }
  }
  return false;
}

export function matchesGlob(glob: CompiledGlob, relativePath: string): boolean {
  let states = initialStates(glob.segments);
  for (const part of relativePath.split('/')) states = advance(glob.segments, states, part);
  return isMatch(glob, states);
}

export function discoverFiles(root: string, patterns: readonly string[]): string[] {
  const { include, exclude } = compileGlobList(patterns);
  const matched: string[] = [];
  const visit = (dir: string, relativeDir: string, states: readonly States[], excluded: readonly States[]): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const next = include.map((glob, i) => advance(glob.segments, states[i]!, entry.name));
      const nextExcluded = exclude.map((glob, i) => advance(glob.segments, excluded[i]!, entry.name));
      const relative = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`;
      if (entry.isFile()) {
        if (include.some((glob, i) => isMatch(glob, next[i]!)) && !exclude.some((glob, i) => isMatch(glob, nextExcluded[i]!))) {
          matched.push(relative);
        }
        continue;
      }
      if (!entry.isDirectory() || entry.name === 'node_modules') continue;
      if (!include.some((glob, i) => canMatchBeneath(glob, next[i]!))) continue;
      const excludedBelow = exclude.some((glob, i) => matchesAllBeneath(glob, nextExcluded[i]!));
      if (excludedBelow && !include.some((glob, i) => reachesDotBeneath(glob, next[i]!))) continue;
      visit(path.join(dir, entry.name), relative, next, nextExcluded);
    }
  };
  visit(
    root,
    '',
    include.map((glob) => initialStates(glob.segments)),
    exclude.map((glob) => initialStates(glob.segments)),
  );
  return matched.toSorted(compareCodePoints);
}

export function compareCodePoints(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; ) {
    const point = a.codePointAt(i)!;
    const diff = point - b.codePointAt(i)!;
    if (diff !== 0) return diff;
    i += point > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

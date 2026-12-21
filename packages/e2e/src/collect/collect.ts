import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { compareCodePoints, compileGlob, compileGlobList, discoverFiles, GLOB_SYNTAX, literalPrefix, matchesGlob } from '@e2e-dev/core/lib/internal/globs';
import { CollectionError, ConfigurationError, isE2EError } from '@e2e-dev/core/lib/internal/errors';
import { isVersionSkewError } from '@e2e-dev/core/lib/internal/realm-slot';
import { canonicalDigest, setupTestId, testId } from '@e2e-dev/core/lib/internal/ids';
import { explainModuleError } from '../config/diagnose.ts';
import { collectFile } from './collect-file.ts';
import { includedFiles, type FileSelection } from './selection.ts';
import { realPath } from './real-path.ts';
import type { ResolvedConfig } from '../config/project.ts';
import { staticSecretLedger } from '@e2e-dev/core/lib/run/secrecy';
import { declarationSite } from './fixture-errors.ts';
import {
  groupChain,
  groupTitles,
  outermostSerialGroup,
  type GroupNode,
  type ModuleRegistration,
  type RegisteredTest,
} from './registry.ts';
import { parallelPlacements, type ParallelPlacement } from './parallel.ts';
import type { SourceLocation } from '@e2e-dev/core/lib/internal/source';
import type { TestIdentity } from '../run/records.ts';
import type { TestOptions } from '../types/test.ts';

export interface CollectedTest extends RegisteredTest, TestIdentity {
  readonly serialRoot: GroupNode | undefined;
  readonly parallel: ParallelPlacement;
  readonly selected: boolean;
  readonly focused: boolean;
}

export function testIdentity(test: CollectedTest): TestIdentity {
  return {
    kind: test.kind,
    title: test.title,
    titlePath: test.titlePath,
    declarationIndex: test.declarationIndex,
    sessions: test.sessions,
    tags: test.tags,
    source: test.source,
    file: test.file,
    id: test.id,
    serialId: test.serialId,
  };
}

export interface CollectedFile {
  readonly file: string;
  readonly absolutePath: string;
  readonly registration: ModuleRegistration;
  readonly tests: readonly CollectedTest[];
  readonly selected: boolean;
  readonly lines?: readonly number[];
  readonly declaredLines?: readonly number[];
}

export interface Collection {
  readonly files: readonly CollectedFile[];
  readonly includedFiles?: ReadonlySet<string>;
  readonly tests: readonly CollectedTest[];
  readonly nearMisses: readonly string[];
  readonly unmatchedPositionals: readonly string[];
  readonly uncollected: readonly UncollectedFile[];
}

export interface UncollectedFile {
  readonly file: string;
  readonly reason: string;
}

const NEAR_MISS_SUFFIXES = [
  '*.test.ts',
  '*.spec.ts',
  '*.test.js',
  '*.spec.js',
  '*.e2e.js',
  '*.e2e.mjs',
  '*.e2e.mts',
  '*.e2e.cts',
  '*.e2e.tsx',
  '*.e2e-spec.ts',
  '*.e2e.test.ts',
  '*.e2e.spec.ts',
];

function findNearMissTestFiles(projectRoot: string, patterns: readonly string[]): string[] {
  const { include, exclude } = compileGlobList(patterns);
  const prefixes = new Set(
    include.map((glob) => {
      const literal = literalPrefix(glob);
      if (literal.length === glob.segments.length) literal.pop();
      return literal.join('/');
    }),
  );
  const candidates = [...prefixes].flatMap((prefix) =>
    NEAR_MISS_SUFFIXES.map((suffix) => (prefix === '' ? `**/${suffix}` : `${prefix}/**/${suffix}`)),
  );
  return discoverFiles(projectRoot, candidates).filter(
    (file) => ![...include, ...exclude].some((glob) => matchesGlob(glob, file)),
  );
}

interface TargetScope {
  readonly platforms: readonly string[] | undefined;
  readonly targets: readonly string[] | undefined;
}

function resolveTargetScope(layers: readonly Pick<TestOptions, 'platforms' | 'targets'>[]): TargetScope {
  let platforms: readonly string[] | undefined;
  let targets: readonly string[] | undefined;
  for (const layer of layers) {
    if (layer.platforms !== undefined) platforms = layer.platforms;
    if (layer.targets !== undefined) targets = layer.targets;
  }
  return { platforms, targets };
}

function disjointLists(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === undefined || b === undefined || a.length === 0 || b.length === 0) return false;
  return !a.some((entry) => b.includes(entry));
}

function scopesDisjoint(a: TargetScope, b: TargetScope): boolean {
  return disjointLists(a.platforms, b.platforms) || disjointLists(a.targets, b.targets);
}

function canonicalScope(scope: TargetScope): {
  readonly platforms?: readonly string[];
  readonly targets?: readonly string[];
} {
  return {
    ...(scope.platforms === undefined ? {} : { platforms: [...new Set(scope.platforms)].toSorted(compareCodePoints) }),
    ...(scope.targets === undefined ? {} : { targets: [...new Set(scope.targets)].toSorted(compareCodePoints) }),
  };
}

function scopeDisambiguator(scopes: readonly TargetScope[]): string {
  const unique = [...new Set(scopes.map((scope) => canonicalDigest(canonicalScope(scope))))].toSorted(compareCodePoints);
  const digest = unique.length === 1 ? unique[0]! : canonicalDigest(unique);
  return digest.slice(0, 12);
}

function serialSourceId(file: string, group: GroupNode): string {
  return `serial::${testId(file, groupTitles(group))}`;
}

export function deriveTestIds(file: string, tests: readonly RegisteredTest[]): string[] {
  const entries = tests.map((registered) => {
    const layers = [...groupChain(registered.group).map((group) => group.options), registered.options];
    return {
      registered,
      baseId: testId(file, registered.titlePath),
      scope: resolveTargetScope(layers),
    };
  });

  const groups = new Map<string, (typeof entries)[number][]>();
  for (const entry of entries) {
    const bucket = groups.get(entry.baseId);
    if (bucket === undefined) {
      groups.set(entry.baseId, [entry]);
      continue;
    }
    for (const existing of bucket) {
      if (!scopesDisjoint(existing.scope, entry.scope)) {
        throw new CollectionError(
          `duplicate title path ${entry.registered.titlePath.join(' > ')} in ${file}; tests sharing a title path must declare disjoint platforms or disjoint targets`,
        );
      }
    }
    bucket.push(entry);
  }

  return entries.map((entry) => {
    const rawId = entry.registered.kind === 'setup'
      ? setupTestId(file, entry.registered.titlePath)
      : entry.baseId;
    return groups.get(entry.baseId)!.length === 1 ? rawId : `${rawId}::#${scopeDisambiguator([entry.scope])}`;
  });
}

function deriveSerialIds(
  file: string,
  tests: readonly RegisteredTest[],
  serialRoots: readonly (GroupNode | undefined)[],
): ReadonlyMap<GroupNode, string> {
  const scopesByRoot = new Map<GroupNode, TargetScope[]>();
  for (let index = 0; index < serialRoots.length; index += 1) {
    const root = serialRoots[index];
    if (root === undefined) continue;
    const registered = tests[index]!;
    const scope = resolveTargetScope([
      ...groupChain(registered.group).map((group) => group.options),
      registered.options,
    ]);
    const list = scopesByRoot.get(root);
    if (list === undefined) scopesByRoot.set(root, [scope]);
    else list.push(scope);
  }

  const byBaseId = new Map<string, { readonly group: GroupNode; readonly scopes: readonly TargetScope[] }[]>();
  for (const [root, scopes] of scopesByRoot) {
    const baseId = serialSourceId(file, root);
    const bucket = byBaseId.get(baseId);
    if (bucket === undefined) byBaseId.set(baseId, [{ group: root, scopes }]);
    else bucket.push({ group: root, scopes });
  }

  const rootScopesDisjoint = (a: readonly TargetScope[], b: readonly TargetScope[]): boolean =>
    a.every((scopeA) => b.every((scopeB) => scopesDisjoint(scopeA, scopeB)));

  const resolved = new Map<GroupNode, string>();
  for (const [baseId, bucket] of byBaseId) {
    if (bucket.length === 1) {
      resolved.set(bucket[0]!.group, baseId);
      continue;
    }
    const visited = new Set<number>();
    const components: (typeof bucket)[] = [];
    for (let start = 0; start < bucket.length; start += 1) {
      if (visited.has(start)) continue;
      const component: typeof bucket = [];
      const queue = [start];
      visited.add(start);
      while (queue.length > 0) {
        const current = queue.shift()!;
        const entry = bucket[current]!;
        component.push(entry);
        for (let other = 0; other < bucket.length; other += 1) {
          if (visited.has(other)) continue;
          if (!rootScopesDisjoint(entry.scopes, bucket[other]!.scopes)) {
            visited.add(other);
            queue.push(other);
          }
        }
      }
      components.push(component);
    }
    if (components.length === 1) {
      for (const entry of bucket) resolved.set(entry.group, baseId);
      continue;
    }
    for (const component of components) {
      const id = `${baseId}::#${scopeDisambiguator(component.flatMap((entry) => entry.scopes))}`;
      for (const entry of component) resolved.set(entry.group, id);
    }
  }
  return resolved;
}

function declaredIn(absolutePath: string, source: SourceLocation | undefined): boolean {
  if (source === undefined) return false;
  return source.file === absolutePath || realPath(source.file) === realPath(absolutePath);
}

function toCollectedTests(
  file: string,
  absolutePath: string,
  registration: ModuleRegistration,
  selected: boolean,
  lines: readonly number[] | undefined,
): CollectedTest[] {
  const ids = deriveTestIds(file, registration.tests);
  const serialRoots = registration.tests.map((registered) => outermostSerialGroup(registered.group));
  const serialIds = deriveSerialIds(file, registration.tests, serialRoots);
  const placementOf = parallelPlacements(registration, (group) => serialIds.get(group)!);
  const isSelected = registration.tests.map(
    (registered) =>
      selected &&
      (lines === undefined || (declaredIn(absolutePath, registered.source) && lines.includes(registered.source!.line))),
  );
  const focused = focusedTests(registration.tests, isSelected);
  return registration.tests.map((registered, index) => {
    const serialRoot = serialRoots[index];
    return {
      ...registered,
      file,
      id: ids[index]!,
      serialRoot,
      parallel: placementOf(groupChain(registered.group)),
      serialId: serialRoot === undefined ? undefined : serialIds.get(serialRoot),
      selected: isSelected[index]!,
      focused: focused[index]!,
    };
  });
}

function focusedTests(tests: readonly RegisteredTest[], isSelected: readonly boolean[]): boolean[] {
  const markers = tests.map((test, index) => isSelected[index] ? [
    ...groupChain(test.group).filter((group) => group.options.only === true),
    ...(test.options.only === true ? [test] : []),
  ] : []);
  const narrowed = new Set(markers.flatMap((onPath) => onPath.slice(0, -1)));
  return tests.map((test, index) => {
    const innermost = markers[index]!.at(-1);
    return innermost === test || (innermost !== undefined && !narrowed.has(innermost));
  });
}

export function relativeToRoot(
  projectRoot: string,
  filePath: string,
  platformPath: typeof path = path,
): string {
  const relative = platformPath.isAbsolute(filePath)
    ? platformPath.relative(projectRoot, filePath)
    : filePath;
  if (platformPath.isAbsolute(relative)) {
    throw new CollectionError(`test file is outside the project root: ${filePath}`);
  }
  const normalized = path.posix.normalize(relative.split(platformPath.sep).join('/'));
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new CollectionError(`test file is outside the project root: ${filePath}`);
  }
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

function onDiskRelativePath(projectRoot: string, absolutePath: string): string | undefined {
  try {
    const real = realpathSync.native(absolutePath);
    const realRoot = realpathSync.native(projectRoot);
    return relativeToRoot(realRoot, real);
  } catch {
    return undefined;
  }
}

export interface PositionalSelection {
  readonly files: readonly string[];
  readonly unmatched: readonly string[];
  readonly lines: ReadonlyMap<string, readonly number[]>;
}

const LINE_SUFFIX = /^(.+):([1-9]\d*)$/u;

function splitLine(projectRoot: string, positional: string): { readonly path: string; readonly line: number | undefined } {
  const match = LINE_SUFFIX.exec(positional);
  if (match === null || statSync(path.resolve(projectRoot, positional), { throwIfNoEntry: false }) !== undefined) {
    return { path: positional, line: undefined };
  }
  return { path: match[1]!, line: Number(match[2]) };
}

export function selectPositionals(
  projectRoot: string,
  discovered: readonly string[],
  positionals: readonly string[],
): PositionalSelection {
  if (positionals.length === 0) return { files: discovered, unmatched: [], lines: new Map() };
  const selected = new Set<string>();
  const whole = new Set<string>();
  const lines = new Map<string, number[]>();
  const unmatched: string[] = [];
  for (const positional of positionals) {
    const { path: named, line } = splitLine(projectRoot, positional);
    const matches = positionalMatcher(projectRoot, named);
    let matchedAny = false;
    for (const file of discovered) {
      if (!matches(file)) continue;
      selected.add(file);
      matchedAny = true;
      if (line === undefined) whole.add(file);
      else lines.set(file, [...(lines.get(file) ?? []), line]);
    }
    if (!matchedAny) unmatched.push(positional);
  }
  for (const file of whole) lines.delete(file);
  return { files: discovered.filter((file) => selected.has(file)), unmatched, lines };
}

export function excludingEntry(projectRoot: string, tests: readonly string[], positional: string): string | undefined {
  const typed = relativeToRoot(projectRoot, splitLine(projectRoot, positional).path);
  if (GLOB_SYNTAX.test(typed)) return undefined;
  const absolutePath = path.resolve(projectRoot, typed);
  const including = tests.filter((entry) => !entry.startsWith('!'));
  const excluding = tests.filter((entry) => entry.startsWith('!'));
  const { include } = compileGlobList(including);
  const named =
    statSync(absolutePath, { throwIfNoEntry: false }) === undefined
      ? [typed, ...discoverFiles(projectRoot, including).filter(nameMatcher(typed))]
      : [onDiskRelativePath(projectRoot, absolutePath) ?? typed];
  for (const file of named.filter((candidate) => include.some((glob) => matchesGlob(glob, candidate)))) {
    const entry = excluding.find((exclusion) => matchesGlob(compileGlob(exclusion.slice(1)), file));
    if (entry !== undefined) return entry;
  }
  return undefined;
}

function positionalMatcher(projectRoot: string, positional: string): (file: string) => boolean {
  const normalized = relativeToRoot(projectRoot, positional);
  if (normalized === '.') return () => true;
  const absolutePath = path.resolve(projectRoot, normalized);
  const stats = statSync(absolutePath, { throwIfNoEntry: false });
  if (stats !== undefined) {
    const onDisk = onDiskRelativePath(projectRoot, absolutePath) ?? normalized;
    if (stats.isDirectory()) {
      const prefix = `${onDisk}/`;
      return (file) => file.startsWith(prefix);
    }
    return (file) => file === onDisk;
  }
  if (GLOB_SYNTAX.test(normalized)) {
    const glob = compileGlob(normalized);
    return (file) => matchesGlob(glob, file);
  }
  return nameMatcher(normalized);
}

function nameMatcher(name: string): (file: string) => boolean {
  const suffix = `/${name}`;
  const bareName = !name.includes('/') && !name.includes('.');
  return (file) => {
    if (file === name || file.endsWith(suffix)) return true;
    if (!bareName) return false;
    const base = file.slice(file.lastIndexOf('/') + 1);
    const dot = base.indexOf('.');
    return (dot === -1 ? base : base.slice(0, dot)) === name;
  };
}

export function collectFromRegistration(
  projectRoot: string,
  filePath: string,
  registration: ModuleRegistration,
  selected = true,
  lines?: readonly number[],
): CollectedFile {
  const file = relativeToRoot(projectRoot, filePath);
  return {
    file,
    absolutePath: path.resolve(projectRoot, file),
    registration,
    tests: toCollectedTests(file, filePath, registration, selected, lines),
    selected,
    ...(lines === undefined
      ? {}
      : {
          lines,
          declaredLines: registration.tests.flatMap((test) => (declaredIn(filePath, test.source) ? [test.source!.line] : [])),
        }),
  };
}

export function collectInMemory(
  projectRoot: string,
  file: string,
  registration: ModuleRegistration,
  setups?: Collection,
): Collection {
  const collected = collectFromRegistration(projectRoot, path.join(projectRoot, file), registration);
  const files = [...(setups?.files ?? []), collected];
  return {
    files,
    tests: files.flatMap((entry) => entry.tests),
    nearMisses: [],
    unmatchedPositionals: [],
    uncollected: setups?.uncollected ?? [],
  };
}

export async function collectSetups(config: ResolvedConfig): Promise<Collection> {
  const discovered = discoverFiles(config.projectRoot, config.tests);
  const { files, uncollected } = await collectFiles(config, discovered, () => false, true, new Map(), undefined);
  return { files, tests: files.flatMap((entry) => entry.tests), nearMisses: [], unmatchedPositionals: [], uncollected };
}

export async function collect(
  config: ResolvedConfig,
  positionals: readonly string[] = [],
  graph?: string,
  selection?: FileSelection,
): Promise<Collection> {
  const discovered = discoverFiles(config.projectRoot, config.tests);
  const included = selection === undefined ? undefined : await includedFiles(selection, config.projectRoot, discovered);
  const { files: selectedFiles, unmatched, lines } = selectPositionals(config.projectRoot, discovered, positionals);
  const selected = new Set(selectedFiles);
  const isSelected = (file: string): boolean => selected.has(file) && (included === undefined || included.has(file));
  const { files, uncollected } = await collectFiles(config, discovered, isSelected, positionals.length > 0 || included !== undefined, lines, graph);
  return {
    files,
    ...(included === undefined ? {} : { includedFiles: included }),
    tests: files.flatMap((file) => file.tests),
    nearMisses: discovered.length === 0 ? findNearMissTestFiles(config.projectRoot, config.tests) : [],
    unmatchedPositionals: unmatched,
    uncollected,
  };
}

function isCollectionError(cause: unknown): cause is Error {
  return isE2EError(cause) && cause.code === 'COLLECTION_ERROR';
}

async function collectFiles(
  config: ResolvedConfig,
  discovered: readonly string[],
  isSelected: (file: string) => boolean,
  narrowed: boolean,
  lines: ReadonlyMap<string, readonly number[]>,
  graph: string | undefined,
): Promise<{ files: CollectedFile[]; uncollected: UncollectedFile[] }> {
  const files: CollectedFile[] = [];
  const uncollected: UncollectedFile[] = [];
  const { redact } = staticSecretLedger(config.allSecrets);
  for (const file of discovered) {
    const absolutePath = path.join(config.projectRoot, file);
    const skippable = narrowed && !isSelected(file);
    let registration: ModuleRegistration;
    try {
      registration = await collectFile(absolutePath, 'collect', redact, graph, config);
    } catch (cause) {
      if (isVersionSkewError(cause)) {
        throw cause instanceof ConfigurationError ? cause : new ConfigurationError(cause.code, cause.message, { cause });
      }
      if (skippable) {
        uncollected.push({ file, reason: isCollectionError(cause) ? cause.message : explainModuleError(cause, absolutePath) });
        continue;
      }
      if (isE2EError(cause) && cause.code === 'TYPESCRIPT_COMPILER_UNAVAILABLE') throw cause;
      if (isCollectionError(cause)) throw new CollectionError(`${declarationSite(cause, config.projectRoot, file)}: ${cause.message}`, { cause });
      throw new CollectionError(
        `failed to collect ${file}: ${explainModuleError(cause, absolutePath)}`,
        { cause },
      );
    }
    try {
      files.push(collectFromRegistration(config.projectRoot, absolutePath, registration, isSelected(file), lines.get(file)));
    } catch (cause) {
      if (!skippable || !isCollectionError(cause)) throw cause;
      uncollected.push({ file, reason: cause.message });
    }
  }
  return { files, uncollected };
}

import { staticSecretLedger } from '@e2e-dev/core/lib/run/secrecy';
import { ConfigurationError, CollectionError, recordedText, truncateUtf8 } from '@e2e-dev/core/lib/internal/errors';
import { resultId } from '@e2e-dev/core/lib/internal/ids';
import { expectedFailureOption } from '../internal/expected-failure.ts';
import { didYouMean, suggestionNote } from '@e2e-dev/core/lib/internal/suggest';
import type { ResolvedConfig, ResolvedTarget } from '../config/project.ts';
import { attemptKeep, attemptVideo, pairRecording, type AttemptRecordings } from '../run/recording-modes.ts';
import type { RecordingMode } from '../types/project.ts';
import type { TestOptions } from '../types/test.ts';
import { excludingEntry, type Collection, type CollectedTest, type UncollectedFile } from './collect.ts';
import { assertFixtureUse } from './fixture-use.ts';
import { groupChain, type ModuleRegistration } from './registry.ts';
import { isOffTarget, type SkipInfo } from '../run/records.ts';

export interface ResolvedTestOptions {
  readonly timeout: number;
  readonly retries: number;
  readonly platforms: readonly string[] | undefined;
  readonly targets: readonly string[] | undefined;
  readonly session: string | undefined;
  readonly sessions: readonly string[];
  readonly agentContext: string | undefined;
  readonly agents: readonly string[];
  readonly skipReason: string | undefined;
  readonly expectedFailure: string | undefined;
  readonly serial: boolean;
  readonly trace: RecordingMode | undefined;
  readonly video: RecordingMode | undefined;
  readonly failOnAppError: boolean | undefined;
}

export interface TestTargetPair {
  readonly test: CollectedTest;
  readonly target: ResolvedTarget;
  readonly agent: string;
  readonly repeat: number;
  readonly options: ResolvedTestOptions;
  readonly disposition: 'run' | 'skip' | 'filtered';
  readonly skip: SkipInfo | undefined;
}

export interface TargetSelection {
  readonly target: ResolvedTarget;
  readonly pairs: readonly TestTargetPair[];
}

export interface Selection {
  readonly pairs: readonly TestTargetPair[];
  readonly perTarget: readonly TargetSelection[];
}

export interface TestExclusion {
  readonly filter: string;
  readonly reason: string;
}

/** How several `--tag` values combine: a test carries any of them, or every one. */
export type TagMode = 'any' | 'all';

/** One shard of a run split `total` ways, `index` counted from 1 (`--shard 2/3`). */
export interface Shard {
  readonly index: number;
  readonly total: number;
}

export interface SelectionFilters {
  readonly tags?: readonly string[];
  readonly tagMode?: TagMode;
  readonly excludeTags?: readonly string[];
  readonly grep?: readonly RegExp[];
  readonly grepInvert?: readonly RegExp[];
  readonly lastFailed?: ReadonlySet<string>;
  readonly shard?: Shard;
  readonly excluded?: ReadonlyMap<string, TestExclusion>;
  readonly targetIds?: readonly string[];
}

const FILTERED_REASON = {
  file: 'file not selected by a positional argument',
  selection: 'file not in selection.include',
  line: 'not declared at a line a positional named',
  focus: 'not focused by .only',
  tags: 'tag filter did not match',
  excludedTag: 'carries an excluded tag',
  grep: 'title does not match --grep',
  grepInvert: 'title matches --grep-invert',
  lastFailed: 'did not fail in the last run',
  shard: 'outside the shard',
} as const;

export function resolveOptions(test: CollectedTest, config: ResolvedConfig): ResolvedTestOptions {
  const chain = groupChain(test.group);
  const layers = [...chain.map((group) => group.options), test.options];

  let timeout = config.timeout;
  let retries = config.retries;
  let platforms: readonly string[] | undefined;
  let targets: readonly string[] | undefined;
  let session: string | undefined;
  let sessions: readonly string[] = [];
  let pin: readonly string[] | undefined;
  let skipReason: string | undefined;
  let fail: TestOptions['fail'];
  let trace: TestOptions['trace'];
  let video: TestOptions['video'];
  let failOnAppError: TestOptions['failOnAppError'];
  const agentContextParts: string[] = [];

  for (const layer of layers) {
    if (layer.timeout !== undefined) timeout = layer.timeout;
    if (layer.retries !== undefined) retries = layer.retries;
    if (layer.trace !== undefined) trace = layer.trace;
    if (layer.video !== undefined) video = layer.video;
    if (layer.failOnAppError !== undefined) failOnAppError = layer.failOnAppError;
    if (layer.platforms !== undefined) platforms = layer.platforms;
    if (layer.targets !== undefined) targets = layer.targets;
    if (layer.session !== undefined) session = layer.session;
    if (layer.sessions !== undefined) sessions = layer.sessions;
    if (layer.agent !== undefined) pin = typeof layer.agent === 'string' ? [layer.agent] : layer.agent;
    if (layer.agentContext !== undefined) agentContextParts.push(layer.agentContext);
    if (layer.skip) {
      skipReason = typeof layer.skip === 'string' ? layer.skip : 'skipped';
    }
    if (typeof layer.fail === 'string' && layer.fail.trim() !== '') fail = layer.fail;
    else if (expectedFailureOption(layer.fail) !== undefined && fail === undefined) fail = true;
  }

  const serialRoot = test.serialRoot;
  if (serialRoot !== undefined) {
    let serialRetries = config.retries;
    let serialTrace: TestOptions['trace'];
    let serialVideo: TestOptions['video'];
    for (const group of chain) {
      if (group.options.retries !== undefined) serialRetries = group.options.retries;
      if (group.options.trace !== undefined) serialTrace = group.options.trace;
      if (group.options.video !== undefined) serialVideo = group.options.video;
      if (group === serialRoot) break;
    }
    retries = serialRetries;
    trace = serialTrace;
    video = serialVideo;
  }

  for (const name of pin ?? []) {
    if (config.agents.has(name)) continue;
    throw new CollectionError(
      `test "${test.titlePath.join(' > ')}" in ${test.file} names agent "${name}", which agents does not define; configured: ${[...config.agents.keys()].join(', ')}${didYouMean(name, [...config.agents.keys()])}`,
    );
  }

  const targetNames = config.targets.map((target) => target.name);
  for (const name of targets ?? []) {
    if (targetNames.includes(name)) continue;
    throw new CollectionError(
      `test "${test.titlePath.join(' > ')}" in ${test.file} names target "${name}", which targets does not define; configured: ${targetNames.join(', ')}${didYouMean(name, targetNames)}`,
    );
  }

  return {
    timeout,
    retries,
    platforms,
    targets,
    session,
    sessions,
    agents: effectiveAgents(test, pin, config.agentNames),
    agentContext: agentContextParts.length === 0 ? undefined : agentContextParts.join('\n'),
    skipReason: skipReason === undefined ? undefined : recordedText(skipReason, staticSecretLedger(config.allSecrets).redact, 8192),
    expectedFailure: expectedFailureOption(fail),
    serial: serialRoot !== undefined,
    trace,
    video,
    failOnAppError,
  };
}

export function consumedSessions(options: Pick<ResolvedTestOptions, 'session' | 'sessions'>): readonly string[] {
  return [...new Set([...(options.session === undefined ? [] : [options.session]), ...options.sessions])];
}

export function consumesSession(registration: Pick<ModuleRegistration, 'tests'>): boolean {
  return registration.tests.some((test) => {
    const layers = [...groupChain(test.group).map((group) => group.options), test.options];
    const session = layers.findLast((layer) => layer.session !== undefined)?.session;
    const sessions = layers.findLast((layer) => layer.sessions !== undefined)?.sessions ?? [];
    return session !== undefined || sessions.length > 0;
  });
}

export function pairRecordings(pair: Pick<TestTargetPair, 'options' | 'target'>, attemptIndex: number): AttemptRecordings {
  return {
    trace: attemptKeep(pairRecording(pair, 'trace').mode, attemptIndex),
    video: attemptVideo(pairRecording(pair, 'video'), attemptIndex),
  };
}

function effectiveAgents(
  test: CollectedTest,
  pin: readonly string[] | undefined,
  runAgents: readonly string[],
): readonly string[] {
  if (test.kind === 'setup') return [pin?.[0] ?? runAgents[0]!];
  if (pin === undefined) return runAgents;
  const narrowed = pin.filter((name) => runAgents.includes(name));
  return narrowed.length === 0 ? pin : narrowed;
}

function assertSerialAgentsAgree(
  tests: readonly CollectedTest[],
  optionsByTest: ReadonlyMap<string, ResolvedTestOptions>,
): void {
  const agentsByGroup = new Map<string, readonly string[]>();
  for (const test of tests) {
    if (test.serialId === undefined) continue;
    const agents = optionsByTest.get(test.id)!.agents;
    const groupAgents = agentsByGroup.get(test.serialId);
    if (groupAgents === undefined) {
      agentsByGroup.set(test.serialId, agents);
      continue;
    }
    if (groupAgents.length === agents.length && groupAgents.every((name, i) => name === agents[i])) continue;
    throw new CollectionError(
      `serial group "${test.serialRoot?.title ?? test.serialId}" in ${test.file} runs as agents [${groupAgents.join(', ')}] but its member "${test.title}" pins [${agents.join(', ')}]; pin the agent on the serial describe and name another per call with { agent }`,
    );
  }
}

function matchesTags(declared: readonly string[], tags: readonly string[] | undefined, tagMode: TagMode): boolean {
  if (tags === undefined || tags.length === 0) return true;
  const has = (tag: string): boolean => declared.includes(tag);
  return tagMode === 'all' ? tags.every(has) : tags.some(has);
}

function grepText(test: Pick<CollectedTest, 'titlePath'>): string {
  return test.titlePath.join(' ');
}

function matchesAny(patterns: readonly RegExp[], text: string): boolean {
  return patterns.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

function patternFilters(filters: SelectionFilters): { grep: readonly RegExp[] | undefined; grepInvert: readonly RegExp[] | undefined } {
  const present = (patterns: readonly RegExp[] | undefined): readonly RegExp[] | undefined =>
    patterns !== undefined && patterns.length > 0 ? patterns : undefined;
  return { grep: present(filters.grep), grepInvert: present(filters.grepInvert) };
}

export function selectTargets(
  targets: readonly ResolvedTarget[],
  targetIds: readonly string[] | undefined,
): readonly ResolvedTarget[] {
  if (targetIds === undefined || targetIds.length === 0) return targets;
  const names = targets.map((target) => target.name);
  const known = new Set(names);
  for (const id of targetIds) {
    if (!known.has(id)) {
      throw new ConfigurationError(
        'UNKNOWN_TARGET',
        `unknown target ID "${id}"; the config declares ${names.map((name) => `"${name}"`).join(', ')}${didYouMean(id, names)}`,
      );
    }
  }
  const selected = new Set(targetIds);
  return targets.filter((target) => selected.has(target.name));
}

export function select(
  collection: Collection,
  config: ResolvedConfig,
  filters: SelectionFilters = {},
  flags: { passWithNoTests?: boolean; noTestsHint?: string } = {},
): Selection {
  const tagMode = filters.tagMode ?? 'any';
  const targets = selectTargets(config.targets, filters.targetIds);

  const focused = collection.tests.filter((test) => test.focused && test.selected);
  if (focused.length > 0 && config.ci) {
    throw new ConfigurationError(
      'ONLY_IN_CI',
      `.only is rejected in CI: ${focused.map((test) => test.id).join(', ')}`,
    );
  }

  const optionsByTest = new Map<string, ResolvedTestOptions>();
  for (const test of collection.tests) {
    optionsByTest.set(test.id, resolveOptions(test, config));
  }
  const excludedFiles = new Map<string, string>();
  for (const { file, selected } of collection.files) {
    if (!selected) excludedFiles.set(file, collection.includedFiles?.has(file) === false ? FILTERED_REASON.selection : FILTERED_REASON.file);
  }

  assertSerialAgentsAgree(collection.tests, optionsByTest);
  const sessionProducers = collectSessionProducers(collection.tests);
  const pairFilters =
    filters.lastFailed === undefined
      ? filters
      : { ...filters, lastFailed: withSetupConsumers(filters.lastFailed, collection.tests, targets, optionsByTest, sessionProducers) };

  const pairs: TestTargetPair[] = [];
  for (const target of targets) {
    for (const test of collection.tests) {
      const options = optionsByTest.get(test.id)!;
      for (const agent of options.agents) {
        pairs.push(classifyPair(test, target, agent, options, focused, excludedFiles, pairFilters, tagMode));
      }
    }
  }

  const withClosure = applySerialClosure(pairs);
  const withShard = filters.shard === undefined ? withClosure : applyShard(withClosure, filters.shard);
  const withExclusions =
    filters.excluded === undefined ? withShard : applySerialClosure(applyExclusions(withShard, filters.excluded));
  const withSessions = applySessionSelection(withExclusions, sessionProducers, collection.uncollected);
  assertFixtureUse(withSessions, collection, config.projectRoot);

  const runnableOrdinary = withSessions.filter(
    (pair) => pair.disposition === 'run' && pair.test.kind === 'test',
  );
  if (runnableOrdinary.length === 0 && flags.passWithNoTests !== true) {
    throw new ConfigurationError(
      'NO_TESTS',
      `${describeNoTests(collection, config, filters, withSessions)}; ${flags.noTestsHint ?? 'pass --pass-with-no-tests to allow this'}`,
    );
  }

  return {
    pairs: withSessions,
    perTarget: targets.map((target) => ({
      target,
      pairs: withSessions.filter((pair) => pair.target.name === target.name),
    })),
  };
}

export function repeatEach(selection: Selection, times: number): Selection {
  if (times <= 1) return selection;
  const expand = (pairs: readonly TestTargetPair[]): TestTargetPair[] =>
    pairs.flatMap((pair) => {
      if (pair.disposition !== 'run' || pair.test.kind !== 'test') return [pair];
      return Array.from({ length: times }, (_, repeat) => ({ ...pair, repeat }));
    });
  return {
    pairs: expand(selection.pairs),
    perTarget: selection.perTarget.map(({ target, pairs }) => ({ target, pairs: expand(pairs) })),
  };
}

const MAX_NAMED_FILES = 3;

function nameFiles(files: readonly string[]): string {
  const shown = files.slice(0, MAX_NAMED_FILES).join(', ');
  const rest = files.length - MAX_NAMED_FILES;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

function describeNoTests(
  collection: Collection,
  config: ResolvedConfig,
  filters: SelectionFilters,
  pairs: readonly TestTargetPair[],
): string {
  const { files, nearMisses, unmatchedPositionals, tests } = collection;
  const discovered = files.map((file) => file.file);
  const exclusions = new Map(
    unmatchedPositionals.map((positional) => [positional, excludingEntry(config.projectRoot, config.tests, positional)]),
  );
  const excludedNote = (positional: string): string => {
    const entry = exclusions.get(positional);
    return entry === undefined ? '' : ` (excluded by the tests entry ${JSON.stringify(entry)})`;
  };
  const excluded = unmatchedPositionals.filter((positional) => exclusions.get(positional) !== undefined);
  if (discovered.length === 0 && excluded.length > 0) {
    return `no test file matched ${excluded.map((positional) => `${positional}${excludedNote(positional)}`).join(', ')}; the config globs discovered no file`;
  }
  if (discovered.length === 0) {
    const globs = config.tests.map((glob) => `"${glob}"`).join(', ');
    const where = `no test file matched ${globs} under ${config.projectRoot}`;
    const javascript = ['.e2e.js', '.e2e.mjs'].find((suffix) => nearMisses.length > 0 && nearMisses.every((file) => file.endsWith(suffix)));
    if (javascript !== undefined) {
      return `${where}; found ${nameFiles(nearMisses)}, which the pattern does not match: set tests in the config to a glob such as "tests/**/*${javascript}"`;
    }
    if (nearMisses.length > 0) {
      return `${where}; found ${nameFiles(nearMisses)}, which the pattern does not match: rename to *.e2e.ts, or set tests in the config to a glob that matches`;
    }
    return `${where}; create a test file such as tests/example.e2e.ts, or set tests in the config`;
  }
  if (!files.some((file) => file.selected) && unmatchedPositionals.length > 0) {
    const baseNames = discovered.map((file) => file.slice(file.lastIndexOf('/') + 1));
    const named = unmatchedPositionals
      .map((positional) => `${positional}${excludedNote(positional) || suggestionNote(positional, discovered) || suggestionNote(positional, baseNames)}`)
      .join(', ');
    return `no test file matched ${named}; the config globs discovered ${nameFiles(discovered)}`;
  }
  if (tests.length === 0) {
    const named = nameFiles(discovered);
    return `${named} registered no tests; import { test } from 'e2e' (or from the engine package) and call test() at the top level of the module`;
  }
  const reasons = new Map<string, Set<string>>();
  const count = (reason: string, test: CollectedTest): void => {
    const ids = reasons.get(reason) ?? new Set<string>();
    ids.add(test.id);
    reasons.set(reason, ids);
  };
  const declaredTags = [...new Set(pairs.flatMap((pair) => pair.test.tags))];
  const tagFilter =
    filters.tags === undefined || filters.tags.length === 0
      ? undefined
      : describeTagFilter(filters.tags, filters.tagMode ?? 'any', declaredTags);
  const { grep, grepInvert } = patternFilters(filters);
  const filterNames = new Map<string, string | undefined>([
    [FILTERED_REASON.line, describeLines(collection)],
    [FILTERED_REASON.tags, tagFilter],
    [FILTERED_REASON.excludedTag, filters.excludeTags === undefined ? undefined : `carry one of the excluded tags ${nameTags(filters.excludeTags, declaredTags)}`],
    [FILTERED_REASON.grep, grep === undefined ? undefined : `have titles matching none of ${grep.join(', ')}`],
    [FILTERED_REASON.grepInvert, grepInvert === undefined ? undefined : `have titles matching ${grepInvert.join(', ')}`],
    [
      FILTERED_REASON.lastFailed,
      filters.lastFailed === undefined ? undefined : `${FILTERED_REASON.lastFailed}${filters.lastFailed.size === 0 ? ', which had no failures' : ''}`,
    ],
    [FILTERED_REASON.shard, filters.shard === undefined ? undefined : describeShard(filters.shard, pairs)],
  ]);
  for (const pair of pairs) {
    if (pair.disposition === 'run' && pair.test.kind === 'test') continue;
    if (pair.test.kind === 'setup') {
      count('setup tests, which run only for the sessions selected tests need', pair.test);
      continue;
    }
    switch (pair.skip?.cause) {
      case 'explicit':
        count('skipped explicitly', pair.test);
        break;
      case 'fixme':
        count('marked fixme', pair.test);
        break;
      case 'todo':
        count('marked todo', pair.test);
        break;
      case 'platform-unavailable':
        count(`declare platforms other than ${pair.target.platform}`, pair.test);
        break;
      case 'target-unavailable':
        count(`declare targets other than ${pair.target.name}`, pair.test);
        break;
      case 'filtered':
        count(filterNames.get(pair.skip.reason) ?? pair.skip.reason, pair.test);
        break;
      default:
        count('unselected', pair.test);
    }
  }
  const summary = [...reasons].map(([reason, ids]) => `${ids.size} ${reason}`).join(', ');
  return `${tests.length} tests were collected but none is runnable: ${summary}`;
}

function describeShard(shard: Shard, pairs: readonly TestTargetPair[]): string {
  const items = shardItems(pairs, (pair) => pair.disposition === 'run' || (pair.skip?.cause === 'filtered' && pair.skip.otherShard === true)).length;
  return `fall outside shard ${shard.index}/${shard.total} (${items} ${items === 1 ? 'test' : 'tests'} split across ${shard.total} shards)`;
}

function describeLines(collection: Collection): string | undefined {
  const missed = collection.files.flatMap((file) => {
    if (file.lines === undefined) return [];
    const declared = file.declaredLines ?? [];
    const misses = file.lines.filter((line) => !declared.includes(line));
    if (misses.length === 0) return [];
    const where =
      declared.length === 0 ? 'the file declares no test itself' : `declared at ${declared.length === 1 ? 'line' : 'lines'} ${declared.join(', ')}`;
    return [`${misses.map((line) => `${file.file}:${line}`).join(', ')} ${misses.length === 1 ? 'names' : 'name'} no test (${where})`];
  });
  return missed.length === 0 ? undefined : `${FILTERED_REASON.line}: ${missed.join('; ')}`;
}

function describeTagFilter(tags: readonly string[], tagMode: TagMode, declared: readonly string[]): string {
  const named = nameTags(tags, declared);
  return tagMode === 'all' ? `do not carry all of the tags ${named}` : `carry none of the tags ${named}`;
}

function nameTags(tags: readonly string[], declared: readonly string[]): string {
  return tags
    .map((tag) => (declared.includes(tag) ? tag : `${tag}${suggestionNote(tag, declared) || ' (no test declares it)'}`))
    .join(', ');
}

function collectSessionProducers(
  tests: readonly CollectedTest[],
): ReadonlyMap<string, CollectedTest> {
  const producers = new Map<string, CollectedTest>();
  for (const test of tests) {
    if (test.kind !== 'setup') continue;
    for (const session of test.sessions) {
      const existing = producers.get(session);
      if (existing !== undefined) {
        throw new CollectionError(
          `session "${session}" has duplicate producers: ${existing.id} and ${test.id}`,
        );
      }
      producers.set(session, test);
    }
  }
  return producers;
}

function withSetupConsumers(
  lastFailed: ReadonlySet<string>,
  tests: readonly CollectedTest[],
  targets: readonly ResolvedTarget[],
  optionsByTest: ReadonlyMap<string, ResolvedTestOptions>,
  sessionProducers: ReadonlyMap<string, CollectedTest>,
): ReadonlySet<string> {
  const widened = new Set(lastFailed);
  for (const target of targets) {
    for (const test of tests) {
      const options = optionsByTest.get(test.id)!;
      const rerun = consumedSessions(options).some((session) => {
        const producer = sessionProducers.get(session);
        return producer !== undefined && optionsByTest.get(producer.id)!.agents.some((agent) => lastFailed.has(resultId(producer.id, target.name, agent)));
      });
      if (rerun) for (const agent of options.agents) widened.add(resultId(test.id, target.name, agent));
    }
  }
  return widened;
}

function offTargetReason(option: 'platforms' | 'targets', names: readonly string[]): string {
  return truncateUtf8(`test declares ${option} [${names.join(', ')}]`, 8192);
}

function classifyPair(
  test: CollectedTest,
  target: ResolvedTarget,
  agent: string,
  options: ResolvedTestOptions,
  focused: readonly CollectedTest[],
  excludedFiles: ReadonlyMap<string, string>,
  filters: SelectionFilters,
  tagMode: TagMode,
): TestTargetPair {
  const base = { test, target, agent, repeat: 0, options };

  if (test.kind === 'test') {
    if (!test.selected) {
      return {
        ...base,
        disposition: 'filtered',
        skip: { cause: 'filtered', reason: excludedFiles.get(test.file) ?? FILTERED_REASON.line },
      };
    }
    if (focused.length > 0 && !test.focused) {
      return {
        ...base,
        disposition: 'filtered',
        skip: { cause: 'filtered', reason: FILTERED_REASON.focus },
      };
    }
    if (!matchesTags(test.tags, filters.tags, tagMode)) {
      return {
        ...base,
        disposition: 'filtered',
        skip: { cause: 'filtered', reason: FILTERED_REASON.tags },
      };
    }
    if (filters.excludeTags?.some((tag) => test.tags.includes(tag)) === true) {
      return {
        ...base,
        disposition: 'filtered',
        skip: { cause: 'filtered', reason: FILTERED_REASON.excludedTag },
      };
    }
    const { grep, grepInvert } = patternFilters(filters);
    if (grep !== undefined && !matchesAny(grep, grepText(test))) {
      return {
        ...base,
        disposition: 'filtered',
        skip: { cause: 'filtered', reason: FILTERED_REASON.grep },
      };
    }
    if (grepInvert !== undefined && matchesAny(grepInvert, grepText(test))) {
      return {
        ...base,
        disposition: 'filtered',
        skip: { cause: 'filtered', reason: FILTERED_REASON.grepInvert },
      };
    }
    if (filters.lastFailed !== undefined && !filters.lastFailed.has(resultId(test.id, target.name, agent))) {
      return {
        ...base,
        disposition: 'filtered',
        skip: { cause: 'filtered', reason: FILTERED_REASON.lastFailed },
      };
    }
  }

  if (options.platforms !== undefined && !options.platforms.includes(target.platform)) {
    return {
      ...base,
      disposition: 'filtered',
      skip: {
        cause: 'platform-unavailable',
        reason: offTargetReason('platforms', options.platforms),
      },
    };
  }

  if (options.targets !== undefined && !options.targets.includes(target.name)) {
    return {
      ...base,
      disposition: 'filtered',
      skip: {
        cause: 'target-unavailable',
        reason: offTargetReason('targets', options.targets),
      },
    };
  }

  if (options.skipReason !== undefined) {
    return {
      ...base,
      disposition: 'skip',
      skip: { cause: test.mode === 'fixme' || test.mode === 'todo' ? test.mode : 'explicit', reason: options.skipReason },
    };
  }

  if (test.kind === 'setup') {
    return { ...base, disposition: 'filtered', skip: { cause: 'filtered', reason: 'setup test not required by selection' } };
  }

  return { ...base, disposition: 'run', skip: undefined };
}

function applyExclusions(pairs: readonly TestTargetPair[], excluded: ReadonlyMap<string, TestExclusion>): TestTargetPair[] {
  return pairs.map((pair) => {
    const left = pair.disposition === 'run' && pair.test.kind === 'test' ? excluded.get(pair.test.id) : undefined;
    if (left === undefined) return pair;
    return { ...pair, disposition: 'filtered' as const, skip: { cause: 'filtered' as const, reason: left.reason, filter: left.filter } };
  });
}

function applySerialClosure(pairs: readonly TestTargetPair[]): TestTargetPair[] {
  const selectedSerialUnits = new Set<string>();
  for (const pair of pairs) {
    if (pair.disposition === 'run' && pair.test.serialId !== undefined) {
      selectedSerialUnits.add(`${pair.target.name}::${pair.agent}::${pair.test.serialId}`);
    }
  }
  return pairs.map((pair) => {
    if (pair.test.serialId === undefined) return pair;
    const key = `${pair.target.name}::${pair.agent}::${pair.test.serialId}`;
    if (!selectedSerialUnits.has(key)) return pair;
    if (pair.disposition === 'run') return pair;
    if (pair.disposition === 'filtered' && pair.skip?.cause === 'filtered') {
      if (pair.options.platforms !== undefined && !pair.options.platforms.includes(pair.target.platform)) return pair;
      if (pair.options.targets !== undefined && !pair.options.targets.includes(pair.target.name)) return pair;
      return { ...pair, disposition: 'run' as const, skip: undefined };
    }
    return pair;
  });
}

function shardItems(
  pairs: readonly TestTargetPair[],
  included: (pair: TestTargetPair) => boolean = (pair) => pair.disposition === 'run',
): string[] {
  const items: string[] = [];
  const seen = new Set<string>();
  for (const pair of pairs) {
    if (pair.test.kind !== 'test' || !included(pair)) continue;
    const item = shardItem(pair);
    if (seen.has(item)) continue;
    seen.add(item);
    items.push(item);
  }
  return items;
}

function shardItem(pair: TestTargetPair): string {
  return `${pair.target.name}::${pair.agent}::${pair.test.serialId ?? pair.test.id}`;
}

function applyShard(pairs: readonly TestTargetPair[], shard: Shard): TestTargetPair[] {
  const items = shardItems(pairs);
  const size = Math.floor(items.length / shard.total);
  const remainder = items.length % shard.total;
  const from = (shard.index - 1) * size + Math.min(shard.index - 1, remainder);
  const to = from + size + (shard.index - 1 < remainder ? 1 : 0);
  const kept = new Set(items.slice(from, to));
  let previousKept = shard.index === 1;
  return pairs.map((pair) => {
    if (pair.test.kind !== 'test') return pair;
    if (pair.disposition === 'filtered') return pair;
    if (pair.disposition === 'skip') {
      if (previousKept) return pair;
      return { ...pair, disposition: 'filtered' as const, ...(pair.skip === undefined ? {} : { skip: { ...pair.skip, otherShard: true as const } }) };
    }
    previousKept = kept.has(shardItem(pair));
    if (previousKept) return pair;
    return { ...pair, disposition: 'filtered' as const, skip: { cause: 'filtered' as const, reason: FILTERED_REASON.shard, otherShard: true as const } };
  });
}

function applySessionSelection(
  pairs: readonly TestTargetPair[],
  sessionProducers: ReadonlyMap<string, CollectedTest>,
  uncollected: readonly UncollectedFile[],
): TestTargetPair[] {
  const neededSetups = new Set<string>();
  for (const pair of pairs) {
    if (pair.disposition !== 'run') continue;
    for (const session of consumedSessions(pair.options)) needs(pair, session);
  }
  function needs(pair: TestTargetPair, session: string): void {
    const producer = sessionProducers.get(session);
    if (producer === undefined) {
      const cause =
        uncollected.length === 0
          ? ''
          : `; it may be declared in a file that failed to collect: ${nameFiles(uncollected.map((entry) => `${entry.file} (${entry.reason})`))}`;
      const declared = [...sessionProducers.keys()];
      const known =
        declared.length === 0
          ? '; no collected setup test declares a session'
          : `; setup tests declare ${declared.map((name) => `"${name}"`).join(', ')}${didYouMean(session, declared)}`;
      throw new CollectionError(
        `test "${pair.test.titlePath.join(' > ')}" in ${pair.test.file} consumes session "${session}" but no setup test produces it${known}${cause}`,
      );
    }
    neededSetups.add(`${pair.target.name}::${producer.id}`);
  }
  return pairs.map((pair) => {
    if (pair.test.kind !== 'setup') return pair;
    if (!neededSetups.has(`${pair.target.name}::${pair.test.id}`)) return pair;
    if (isOffTarget(pair.skip?.cause)) {
      throw new CollectionError(
        `setup test ${pair.test.id} is required by a session consumer but cannot run on target "${pair.target.name}": ${pair.skip?.reason ?? ''}`,
      );
    }
    return { ...pair, disposition: 'run' as const, skip: undefined };
  });
}

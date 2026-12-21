import { existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigurationError } from '@e2e-dev/core/lib/internal/errors';
import { canonicalDigest, sha256Hex } from '@e2e-dev/core/lib/internal/ids';
import { isStrictlyInside, realpathOfExisting } from '@e2e-dev/core/lib/internal/paths';
import type { ScreenshotDefaults } from '@e2e-dev/core/lib/config/screenshot-tolerance';
import { didYouMean } from '@e2e-dev/core/lib/internal/suggest';
import { isRecordingMode, legacyTraceSpelling, RECORDING_MODES, type RecordingKind, type ResolvedRecording } from '../run/recording-modes.ts';
import { compileGlob, compileGlobList, literalPrefix } from '@e2e-dev/core/lib/internal/globs';
import { isRecord } from '@e2e-dev/core/lib/internal/objects';
import { boundedInt, describeValue, optionalBoolean, timerMs } from '@e2e-dev/core/lib/config/validate';
import type { ArtifactStore, ArtifactsConfig } from '../types/artifacts.ts';
import type { CacheMode, ModelInstance, PassOptions } from '@e2e-dev/core/lib/types';
import type { ProjectConfig, RecordingMode } from '../types/project.ts';
import { resolveSnapshotPathTemplate } from './snapshot-path.ts';
import { isModelInstance, runLimits } from '@e2e-dev/core/lib/config/agent';
import { basicAuthPasswords, checkBasicAuthSecrets } from '@e2e-dev/core/lib/config/basic-auth';
import { isCiMode, resolveAgents, resolveCacheConfig, resolveSecrets, withProjectSecrets, type CacheDirSource, type ResolvedConfig as AutomationConfig } from '@e2e-dev/core/lib/config/resolve';
import { resolveExpectConfig } from './expect-group.ts';
import { bindTargets, digestTargets, resolveTargets, type PortAssignments, type ResolvedTarget } from './targets.ts';

export { isCiMode, resolveAvailableSecrets, type ResolvedCredential, type ResolvedLimits } from '@e2e-dev/core/lib/config/resolve';
export type { PortAssignments, ResolvedTarget } from './targets.ts';

export interface ResolvedConfig extends AutomationConfig {
  /** Host store every produced artifact is handed to; undefined keeps files local only. */
  readonly artifactStore: ArtifactStore | undefined;
  /** Absolute directory the run writes its results to: `--output`, else the config's `output`, else `<projectRoot>/.e2e`. */
  readonly output: string;
  readonly projectId: string;
  readonly configPath: string | undefined;
  readonly targets: readonly ResolvedTarget[];
  /** The free ports the run assigned (`assignPorts`), by target name; empty until it did. */
  readonly ports: PortAssignments;
  readonly tests: readonly string[];
  readonly toPass: Readonly<Required<PassOptions>>;
  /** The tolerance and scale a `toHaveScreenshot` call starts from: the config's `expect.toHaveScreenshot` over the defaults. */
  readonly toHaveScreenshot: ScreenshotDefaults;
  readonly retries: number;
  readonly failOnSkippedFailure: boolean;
  /** Milliseconds the run may spend running tests before it stops; undefined for no limit. */
  readonly maxDuration: number | undefined;
  readonly workers: number;
  /** Where `toHaveScreenshot` keeps a stored screenshot, from the project root: the config's `snapshotPathTemplate`, else beside the test file. */
  readonly snapshotPathTemplate: string;
  /** `--update-snapshots`: `toHaveScreenshot` rewrites a stored screenshot that differs. */
  readonly updateSnapshots: boolean;
  /** `toHaveScreenshot` passes without reading the screen: `--ignore-snapshots`, else the config's `ignoreSnapshots`. */
  readonly ignoreSnapshots: boolean;
  readonly configDigest: string;
}

export interface CliOverrides {
  retries?: number;
  workers?: number;
  fullyParallel?: boolean;
  actionTimeout?: number;
  assertionTimeout?: number;
  cache?: CacheMode;
  cacheStrict?: boolean;
  updateSnapshots?: boolean;
  output?: string;
  cacheDir?: string;
  ignoreSnapshots?: boolean;
  trace?: RecordingMode;
  video?: RecordingMode;
  agents?: readonly string[];
}

const TOP_LEVEL_KEYS = new Set([
  'projectId',
  'targets',
  'tests',
  'timeout',
  'launchTimeout',
  'actionTimeout',
  'assertionTimeout',
  'toPass',
  'expect',
  'cleanupTimeout',
  'retries',
  'failOnSkippedFailure',
  'failOnAppError',
  'maxDuration',
  'workers',
  'fullyParallel',
  'artifacts',
  'output',
  'snapshotPathTemplate',
  'trace',
  'video',
  'reporters',
  'agents',
  'filters',
  'services',
  'cache',
  'ignoreSnapshots',
  'credentials',
  'secrets',
  'telemetry',
]);

const APP_BELONGS_TO_TARGET =
  "the app under test is declared on its target: targets: [{ engine: web(), app: { url } }] for a browser, targets: [{ engine: mobile({ platform }), app: { bundleId } }] for a device";

const REMOVED_TOP_LEVEL_KEYS: ReadonlyMap<string, string> = new Map([
  ['specVersion', 'delete it; the runner version is the format version'],
  [
    'limits',
    'set maxInputTokens (it was limits.maxModelTokensPerCall) and maxContextBytes (it was limits.maxAgentContextBytes) on each agent; the runner fixes maxLedgerBytes and maxEventsPerStep',
  ],
]);

const FOREIGN_TOP_LEVEL_KEYS: Readonly<Record<string, string>> = {
  testDir: 'test files are selected by tests, a glob such as "tests/**/*.e2e.ts"',
  testMatch: 'test files are selected by tests, a glob such as "tests/**/*.e2e.ts"',
  app: APP_BELONGS_TO_TARGET,
  url: APP_BELONGS_TO_TARGET,
  baseURL: APP_BELONGS_TO_TARGET,
  baseUrl: APP_BELONGS_TO_TARGET,
  webServer: 'the runner starts the app from the target: targets: [{ engine: web(), app: { url, command: { executable, args } } }]',
  use: "browser options are engine options (engine: web({ ... })), and the app under test is the target's app: { url }",
  projects: 'one target per browser or device: targets: [{ engine }]',
  agent: 'agents are named: agents: { default: <what agent held> }; e2e run --agent <name> runs with another',
  screen: 'the test-id attribute is an engine option: engine: web({ testIdAttribute })',
};

function unknownTopLevelKeyHint(key: string): string {
  const foreign = FOREIGN_TOP_LEVEL_KEYS[key];
  return foreign === undefined ? didYouMean(key, [...TOP_LEVEL_KEYS]) : `; ${foreign}`;
}

export function resolveProjectConfig(raw: ProjectConfig, options: ConfigOptions): ResolvedConfig {
  const env = options.env ?? process.env;
  return resolveConfig(withProjectSecrets(raw, env), options);
}

interface ConfigOptions {
  projectRoot: string;
  configPath?: string;
  env?: NodeJS.ProcessEnv;
  cli?: CliOverrides;
}

function resolveConfig(raw: ProjectConfig, options: ConfigOptions): ResolvedConfig {
  const env = options.env ?? process.env;
  const cli = options.cli ?? {};
  const ci = isCiMode(env);

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ConfigurationError('INVALID_CONFIG', 'config must be an object');
  }
  for (const key of Object.keys(raw)) {
    const removed = REMOVED_TOP_LEVEL_KEYS.get(key);
    if (removed !== undefined) {
      throw new ConfigurationError('INVALID_CONFIG', `${key} was removed: ${removed}`);
    }
    if (!TOP_LEVEL_KEYS.has(key)) {
      throw new ConfigurationError(
        'INVALID_CONFIG',
        `unknown config key "${key}"${unknownTopLevelKeyHint(key)}`,
      );
    }
  }

  const recordings = runRecordings(raw, cli);
  const fullyParallel = optionalBoolean(raw.fullyParallel, 'fullyParallel');
  const failOnAppError = optionalBoolean(raw.failOnAppError, 'failOnAppError');
  const targets = resolveTargets(raw.targets, options.projectRoot, (target, where) => {
    const own = optionalBoolean(target.fullyParallel, `${where} fullyParallel`);
    return {
      trace: targetRecording(recordings.trace, target.trace, `${where} trace`, 'trace'),
      video: targetRecording(recordings.video, target.video, `${where} video`, 'video'),
      fullyParallel: cli.fullyParallel ?? own ?? fullyParallel ?? false,
      failOnAppError: optionalBoolean(target.failOnAppError, `${where} failOnAppError`) ?? failOnAppError ?? false,
    };
  });
  const tests = normalizeTests(raw.tests, options.projectRoot);

  const timeout = timerMs(raw.timeout, 'timeout') ?? 120_000;
  const launchTimeout = timerMs(raw.launchTimeout, 'launchTimeout') ?? 60_000;
  const configActionTimeout = timerMs(raw.actionTimeout, 'actionTimeout');
  const { timeout: configAssertionTimeout, toPass, toHaveScreenshot } = resolveExpectConfig(raw);
  const cleanupTimeout = timerMs(raw.cleanupTimeout, 'cleanupTimeout') ?? 30_000;
  const maxDuration = timerMs(raw.maxDuration, 'maxDuration');

  const actionTimeout = timerMs(cli.actionTimeout, '--action-timeout') ?? configActionTimeout ?? 30_000;
  const assertionTimeout = timerMs(cli.assertionTimeout, '--assertion-timeout') ?? configAssertionTimeout ?? 5_000;
  const retries =
    boundedInt(cli.retries, '--retries', 0, 10) ??
    boundedInt(raw.retries, 'retries', 0, 10) ??
    (ci ? 1 : 0);
  const workers =
    boundedInt(cli.workers, '--workers', 1, 1024) ??
    boundedInt(raw.workers, 'workers', 1, 1024) ??
    (ci ? 1 : Math.max(1, Math.floor(os.availableParallelism() / 2)));

  const failOnSkippedFailure = raw.failOnSkippedFailure === undefined ? false : raw.failOnSkippedFailure;
  if (typeof failOnSkippedFailure !== 'boolean') {
    throw new ConfigurationError('INVALID_CONFIG', 'failOnSkippedFailure must be a boolean');
  }

  const configIgnoreSnapshots = optionalBoolean(raw.ignoreSnapshots, 'ignoreSnapshots');
  const artifactStore = resolveArtifactStore(raw);

  const projectId = resolveProjectId(raw.projectId, options.projectRoot);
  const { credentials, secrets, allSecrets } = resolveSecrets(raw, env, basicAuthPasswords(targets));
  checkBasicAuthSecrets(targets, secrets, credentials);
  const { agents, agentNames, agent } = resolveAgents(raw.agents, cli.agents);
  const limits = runLimits(agents.values());
  const { cache, source: cacheSource } = resolveCacheConfig(raw.cache, ci, options.projectRoot, cli, env);
  const output = resolveOutput(raw.output, cli.output, options.projectRoot, cache.dir, cacheSource, tests);

  const resolved: ResolvedConfig = {
    projectId,
    projectRoot: options.projectRoot,
    configPath: options.configPath,
    ci,
    targets,
    ports: {},
    tests,
    timeout,
    launchTimeout,
    actionTimeout,
    assertionTimeout,
    toPass,
    toHaveScreenshot,
    cleanupTimeout,
    retries,
    failOnSkippedFailure,
    maxDuration,
    workers,
    artifactStore,
    output,
    snapshotPathTemplate: resolveSnapshotPathTemplate(raw.snapshotPathTemplate),
    agentNames,
    agent,
    agents,
    cache,
    updateSnapshots: cli.updateSnapshots === true,
    limits,
    ignoreSnapshots: cli.ignoreSnapshots === true || configIgnoreSnapshots === true,
    credentials,
    secrets,
    allSecrets,
    configDigest: computeConfigDigest(raw, projectId, targets),
  };
  return resolved;
}

export function assignPorts<Config extends ResolvedConfig>(config: Config, ports: PortAssignments): Config {
  return { ...config, targets: bindTargets(config.targets, config.projectRoot, ports), ports };
}

const OUTPUT_OWNED_DIRS = ['results', 'sessions', 'videos'] as const;

function isWithin(inner: string, outer: string): boolean {
  return path.relative(outer, inner) === '' || isStrictlyInside(outer, inner);
}

function nearestExisting(target: string): string | undefined {
  for (let current = target; ; current = path.dirname(current)) {
    if (existsSync(current)) return current;
    if (path.dirname(current) === current) return undefined;
  }
}

const DEFAULT_OUTPUT_DIR = '.e2e';

export function resolveOutputDir(
  configured: unknown,
  flag: string | undefined,
  projectRoot: string,
): string {
  const where = flag === undefined ? 'output' : '--output';
  const value: unknown = flag ?? configured;
  if (value !== undefined && (typeof value !== 'string' || value.trim() === '')) {
    throw new ConfigurationError('INVALID_CONFIG', `${where} must be a non-empty path relative to the project root, got ${describeValue(value)}`);
  }
  return path.resolve(projectRoot, value ?? DEFAULT_OUTPUT_DIR);
}

function resolveOutput(
  configured: unknown,
  flag: string | undefined,
  projectRoot: string,
  cacheDir: string,
  cacheSource: CacheDirSource,
  tests: readonly string[],
): string {
  const where = flag === undefined ? 'output' : '--output';
  const value: unknown = flag ?? configured;
  const output = resolveOutputDir(configured, flag, projectRoot);
  const named = value === undefined ? `${where} "${DEFAULT_OUTPUT_DIR}" (the default)` : `${where} ${JSON.stringify(value)}`;
  const refuse = (reason: string): never => {
    throw new ConfigurationError('INVALID_CONFIG', `${named} ${reason}`);
  };
  const root = realpathOfExisting(projectRoot);
  const real = realpathOfExisting(output);
  const cache = realpathOfExisting(cacheDir);
  if (real === root) refuse("is the project root; the run clears <output>/results, so name a directory of its own, such as '.e2e'");
  if (!isWithin(real, root)) refuse(`is outside the project root ${projectRoot}; name a directory inside it`);
  const existing = nearestExisting(output);
  if (existing !== undefined && !statSync(existing).isDirectory()) {
    refuse(
      existing === output
        ? 'is a file; name a directory, which the run creates when it is missing'
        : `is under the file ${path.relative(root, realpathOfExisting(existing))}; name a directory, which the run creates when it is missing`,
    );
  }
  if (isWithin(real, cache)) refuse(`is the cache directory ${path.relative(root, cache)} or inside it; keep results and the replay cache apart`);
  for (const owned of OUTPUT_OWNED_DIRS) {
    if (isWithin(cache, realpathOfExisting(path.join(output, owned)))) {
      refuse(`would hold ${cacheSource} ${path.relative(root, cache)} under ${owned}/, which the run owns; move ${cacheSource} or the output`);
    }
  }
  for (const pattern of tests) {
    if (pattern.startsWith('!')) continue;
    const glob = compileGlob(pattern);
    const names = literalPrefix(glob);
    const scanned = path.join(projectRoot, ...(names.length === glob.segments.length ? names.slice(0, -1) : names));
    if (isWithin(realpathOfExisting(scanned), real)) {
      refuse(`holds ${path.relative(projectRoot, scanned) || '.'}, where the tests glob ${JSON.stringify(pattern)} finds test files; name a directory outside it`);
    }
  }
  return output;
}

const ARTIFACTS_KEYS = new Set(['store']);

const VIDEO_MOVED =
  "video is its own option: video: 'on' in the config or on a target, video: 'retain-on-failure' to keep only failed attempts' recordings, or --video [mode] for one run";

const MODES_LIST = RECORDING_MODES.join(', ');

function removedRecordingReplacement(kinds: readonly unknown[] | undefined, trace: unknown): string {
  const traced = kinds === undefined || kinds.includes('trace');
  const mode = traced ? (legacyTraceSpelling(trace)?.mode ?? 'on') : 'off';
  const parts = [`write trace: '${mode}' at the config root instead (the modes are ${MODES_LIST})`];
  if (kinds?.includes('video') === true) parts.push(VIDEO_MOVED);
  if (kinds !== undefined && !kinds.includes('screenshot')) parts.push('failure screenshots are always captured now');
  return parts.join('; ');
}

function resolveArtifactStore(raw: ProjectConfig): ArtifactStore | undefined {
  const value: unknown = raw.artifacts;
  if (value === undefined) return undefined;
  if (Array.isArray(value)) {
    throw new ConfigurationError('INVALID_CONFIG', `artifacts no longer lists kinds: ${removedRecordingReplacement(value, undefined)}`);
  }
  if (typeof value !== 'object' || value === null) {
    throw new ConfigurationError('INVALID_CONFIG', 'artifacts must be { store }');
  }
  const block = value as Record<string, unknown>;
  const removed = (['kinds', 'trace'] as const).filter((key) => key in block);
  if (removed.length > 0) {
    const declaredKinds = Array.isArray(block['kinds']) ? block['kinds'] : [];
    const kinds = 'kinds' in block ? declaredKinds : undefined;
    const keys = removed.map((key) => `artifacts.${key}`).join(' and ');
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `${keys} ${removed.length === 1 ? 'was' : 'were'} removed: ${removedRecordingReplacement(kinds, block['trace'])}`,
    );
  }
  for (const key of Object.keys(block)) {
    if (key === 'video') throw new ConfigurationError('INVALID_CONFIG', `artifacts.video was removed: ${VIDEO_MOVED}`);
    if (!ARTIFACTS_KEYS.has(key)) {
      throw new ConfigurationError(
        'INVALID_CONFIG',
        `unknown artifacts config key "${key}"${didYouMean(key, [...ARTIFACTS_KEYS])}`,
      );
    }
  }
  const store = (value as ArtifactsConfig).store;
  if (store !== undefined && !isArtifactStore(store)) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      'artifacts.store must implement ArtifactStore: { put(artifact), putLink?(link) }',
    );
  }
  return store;
}

function recordingMode(value: unknown, where: string, kind: RecordingKind): RecordingMode | undefined {
  if (value === undefined) return undefined;
  if (!isRecordingMode(value)) {
    const legacy = kind === 'trace' ? legacyTraceSpelling(value) : undefined;
    if (legacy !== undefined) {
      const spelled = where.startsWith('--') ? `${where} ${legacy.mode}` : `trace: '${legacy.mode}'`;
      throw new ConfigurationError('INVALID_CONFIG', `${where} ${legacy.was} is the old spelling of ${spelled}; the modes are ${MODES_LIST}`);
    }
    throw new ConfigurationError('INVALID_CONFIG', `${where} must be one of ${MODES_LIST}, got ${describeValue(value)}`);
  }
  return value;
}

interface RunRecording {
  readonly cli: RecordingMode | undefined;
  readonly config: RecordingMode | undefined;
  readonly fallback: RecordingMode;
}

function runRecordings(raw: ProjectConfig, cli: CliOverrides): Readonly<Record<RecordingKind, RunRecording>> {
  return {
    trace: { cli: recordingMode(cli.trace, '--trace', 'trace'), config: recordingMode(raw.trace, 'trace', 'trace'), fallback: 'retain-on-failure' },
    video: { cli: recordingMode(cli.video, '--video', 'video'), config: recordingMode(raw.video, 'video', 'video'), fallback: 'off' },
  };
}

function targetRecording(run: RunRecording, own: unknown, where: string, kind: RecordingKind): ResolvedRecording {
  const target = recordingMode(own, where, kind);
  if (run.cli !== undefined) return { mode: run.cli, source: 'run' };
  if (target !== undefined) return { mode: target, source: 'target' };
  if (run.config !== undefined) return { mode: run.config, source: 'run' };
  return { mode: run.fallback, source: 'default' };
}

function isArtifactStore(value: unknown): value is ArtifactStore {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { put?: unknown }).put === 'function' &&
    ['undefined', 'function'].includes(typeof (value as { putLink?: unknown }).putLink)
  );
}

function normalizeTests(tests: unknown, projectRoot: string): readonly string[] {
  const patterns = tests === undefined ? ['tests/**/*.e2e.ts'] : tests;
  const list = typeof patterns === 'string' ? [patterns] : patterns;
  if (!Array.isArray(list)) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `tests must be a glob or a list of globs relative to the project root, got ${describeValue(list)}`,
    );
  }
  if (list.length === 0) {
    throw new ConfigurationError('INVALID_CONFIG', 'tests must not be empty');
  }
  const globs: string[] = [];
  for (const glob of list) {
    if (typeof glob !== 'string' || glob === '') {
      throw new ConfigurationError(
        'INVALID_CONFIG',
        `tests must be a glob or a list of globs relative to the project root, got ${describeValue(glob)} in the list`,
      );
    }
    globs.push(glob);
  }
  if (compileGlobList(globs).include.length === 0) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `tests has only "!" exclusions, which select nothing; add a glob that selects files, such as ["tests/**/*.e2e.ts", ${globs.map((glob) => JSON.stringify(glob)).join(', ')}]`,
    );
  }
  for (const entry of globs) rejectDirectoryEntry(entry, projectRoot);
  return [...new Set(globs)];
}

function rejectDirectoryEntry(entry: string, projectRoot: string): void {
  const excluding = entry.startsWith('!');
  const glob = compileGlob(excluding ? entry.slice(1) : entry);
  const names = literalPrefix(glob);
  if (names.length !== glob.segments.length) return;
  if (statSync(path.join(projectRoot, ...names), { throwIfNoEntry: false })?.isDirectory() !== true) return;
  const dir = names.join('/');
  throw new ConfigurationError(
    'INVALID_GLOB',
    excluding
      ? `tests entry ${JSON.stringify(entry)} names a directory, and a glob names files, so it excludes nothing; write "!${dir}/**" to exclude everything under it`
      : `tests entry ${JSON.stringify(entry)} names a directory, and a glob names files, so it selects nothing; write "${dir}/**/*.e2e.ts" to select the test files under it`,
  );
}

function resolveProjectId(explicit: string | undefined, projectRoot: string): string {
  if (explicit !== undefined) {
    if (explicit.length === 0 || explicit.length > 256) {
      throw new ConfigurationError('INVALID_CONFIG', 'projectId must be 1 through 256 characters');
    }
    return explicit;
  }
  const packageJsonPath = path.join(projectRoot, 'package.json');
  if (existsSync(packageJsonPath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
      const name = isRecord(parsed) ? parsed['name'] : undefined;
      if (typeof name === 'string' && name.length > 0) return name;
    } catch {
    }
  }
  return `unportable-${sha256Hex(projectRoot).slice(0, 32)}`;
}

function modelIdentity(model: ModelInstance): Record<string, string> {
  return {
    provider: model.provider,
    modelId: model.modelId,
    specificationVersion: model.specificationVersion,
  };
}

function computeConfigDigest(
  raw: ProjectConfig & { readonly reporters?: unknown; readonly filters?: unknown; readonly services?: unknown; readonly telemetry?: unknown },
  projectId: string,
  targets: readonly ResolvedTarget[],
): string {
  const {
    expect: matchers,
    failOnSkippedFailure: _failOnSkippedFailure,
    failOnAppError: _failOnAppError,
    maxDuration: _maxDuration,
    fullyParallel: _fullyParallel,
    snapshotPathTemplate: _snapshotPathTemplate,
    filters: _filters,
    services: _services,
    telemetry: _telemetry,
    ignoreSnapshots: _ignoreSnapshots,
    artifacts: _artifacts,
    output: _output,
    trace: _trace,
    video: _video,
    targets: _targets,
    credentials: _credentials,
    secrets: _secrets,
    agents,
    cache,
    reporters,
    ...plain
  } = raw;
  const sanitized: Record<string, unknown> = {
    ...(structuredCloneJsonSafe(plain) as Record<string, unknown>),
    ...(reporters === undefined
      ? {}
      : { reporters: Array.isArray(reporters) ? reporters.filter((reporter) => typeof reporter === 'string') : structuredCloneJsonSafe(reporters) }),
    ...(agents === undefined ? {} : { agents: digestAgents(agents) }),
    ...(cache === undefined ? {} : { cache: digestCache(cache) }),
    ...(matchers?.timeout === undefined ? {} : { assertionTimeout: matchers.timeout }),
    ...(matchers?.toPass === undefined ? {} : { toPass: structuredCloneJsonSafe(matchers.toPass) }),
    projectId,
  };
  if (raw.credentials !== undefined) {
    sanitized['credentials'] = Object.fromEntries(
      Object.entries(raw.credentials).map(([name, credential]) => [
        name,
        { username: credential?.username, password: { secretName: name } },
      ]),
    );
  }
  if (raw.secrets !== undefined) {
    sanitized['secrets'] = Object.fromEntries(
      Object.keys(raw.secrets).map((name) => [name, { secretName: name }]),
    );
  }
  sanitized['targets'] = digestTargets(targets);
  return canonicalDigest(sanitized);
}

function digestAgents(agents: NonNullable<ProjectConfig['agents']>): unknown {
  return Object.fromEntries(
    Object.entries(agents).flatMap(([name, entry]) => {
      if (entry === undefined) {
        return [];
      }

      const { tools, executor, ...options } = entry;
      const digest = {
        ...(structuredCloneJsonSafe(options) as Record<string, unknown>),
        ...(tools === undefined ? {} : { tools: Object.keys(tools).filter((tool) => tools[tool] !== undefined).toSorted() }),
        ...(executor === undefined
          ? {}
          : {
              executor: {
                name: executor.name,
                ...(executor.version === undefined ? {} : { version: executor.version }),
                ...(executor.cache === undefined ? {} : { cache: executor.cache }),
                ...(executor.model === undefined ? {} : { model: modelIdentity(executor.model) }),
                ...(executor.judge === undefined ? {} : { judge: modelIdentity(executor.judge) }),
              },
            }),
      };
      return [[name, digest]];
    }),
  );
}

function digestCache(cache: NonNullable<ProjectConfig['cache']>): unknown {
  if (typeof cache !== 'object' || cache === null) return cache;
  const { store, ...options } = cache;
  return { ...options, ...(store === undefined ? {} : { store: { writable: store.writable } }) };
}

function structuredCloneJsonSafe(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === 'function') return undefined;
      return isModelInstance(item) ? modelIdentity(item) : item;
    }) ?? 'null',
  );
}

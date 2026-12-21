import { copyFile, mkdtemp, readFile, rm, stat, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { E2EError, ConfigurationError, errorMessage } from '@e2e-dev/core/lib/internal/errors';
import { compareCodePoints } from '@e2e-dev/core/lib/internal/globs';
import { resultId, sha256Hex } from '@e2e-dev/core/lib/internal/ids';
import { isPlainObject } from '@e2e-dev/core/lib/internal/options';
import { isStrictlyInside, onDiskPath } from '@e2e-dev/core/lib/internal/paths';
import { outputLayout } from './output.ts';
import { failureBeforeSkip, isOffTarget, skippedItself, type ResultRecord, type SerialGroupRecord } from './records.ts';
import { consumedSessions, type TestTargetPair } from '../collect/select.ts';
import type { ResolvedRunConfig } from '../config/resolve-run.ts';
import { COMMIT_HASH, GitFailure, gitOutput, repositoryRoot, runGit, withGitBudget, type GitBudgetFailure } from '../internal/git.ts';
import type { Report1Document } from '../report/build.ts';
import { writeJsonReport } from '../report/write.ts';
import type { TestFilterCandidate } from '../run-types.ts';
import { isSuiteHookFailure, lastFailedIds } from './last-run.ts';

const SCHEMA_VERSION = 'since-last-run-1';

const CONFIG_DIGEST = /^[a-f0-9]{64}$/u;

const MAX_RECORD_BYTES = 64 * 1024 * 1024;

const RECORD_BUDGET_MS = 120_000;

interface Settled {
  readonly testId: string;
  readonly tree: string;
}

export type SettledTests = ReadonlyMap<string, Settled>;

interface LastRunRecord {
  readonly configDigest: string;
  readonly configFile: string | undefined;
  readonly settled: SettledTests;
}

export interface SinceLastRun extends LastRunRecord {
  readonly tree: string;
  readonly settled: SettledTests;
  readonly missing: string | undefined;
}

export function measureSinceLastRun(config: Pick<ResolvedRunConfig, 'projectRoot' | 'output' | 'cache' | 'configDigest' | 'configPath' | 'ignoreSnapshots' | 'targets'>, interrupt: AbortSignal, budgetMs = RECORD_BUDGET_MS): Promise<SinceLastRun> {
  return withGitBudget(
    interrupt,
    budgetMs,
    async (signal) => {
      const root = await repositoryRoot(onDiskPath(config.projectRoot), signal);
      const [tree, record] = await Promise.all([recordWorkingTree(root, [config.output, config.cache.dir], signal), readRecord(outputLayout(config.output).sinceLastRun)]);
      const failing = config.targets.filter((target) => target.failOnAppError).map((target) => target.name);
      const marks = [...(config.ignoreSnapshots ? ['ignoreSnapshots'] : []), ...(failing.length === 0 ? [] : [`failOnAppError ${JSON.stringify(failing)}`])];
      const configDigest = marks.length === 0 ? config.configDigest : sha256Hex([config.configDigest, ...marks].join('\n'));
      const own = { configDigest, configFile: config.configPath === undefined ? undefined : path.relative(config.projectRoot, config.configPath).split(path.sep).join('/') };
      if ('missing' in record) return { tree, ...own, settled: new Map(), missing: record.missing };
      const other = record.configDigest === own.configDigest && record.configFile === own.configFile ? undefined : "the last run's record is of another config";
      return { tree, ...own, settled: other === undefined ? record.settled : new Map(), missing: other };
    },
    unavailable('recording the working tree for --since-last-run', '--since-last-run could not record the working tree in a git repository'),
  );
}

function unavailable(doing: string, what: string): (failed: GitBudgetFailure) => Error {
  return (failed) =>
    failed.kind === 'interrupted'
      ? new E2EError('interrupted', 'INTERRUPTED', `interrupted while ${doing}`)
      : new ConfigurationError('SINCE_LAST_RUN_UNAVAILABLE', `${what}: ${failed.why}`, { cause: failed.cause });
}

async function recordWorkingTree(root: string, written: readonly string[], signal: AbortSignal): Promise<string> {
  const index = path.resolve(root, (await gitOutput(root, ['rev-parse', '--git-path', 'index'], signal)).replace(/\r?\n$/u, ''));
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'e2e-since-last-run-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') };
    await copyIndex(index, env.GIT_INDEX_FILE);
    const repository = onDiskPath(root);
    const leftOut = written.map(onDiskPath).filter((directory) => isStrictlyInside(repository, directory)).map((directory) => path.relative(repository, directory).split(path.sep).join('/'));
    const excluded = await Promise.all(
      leftOut.map(async (directory) => ((await runGit(root, ['check-ignore', '--no-index', '--quiet', '--', directory], { signal })).exitCode === 0 ? [] : [`:(exclude,literal)${directory}`])),
    );
    const everything = ['--', '.', ...excluded.flat()];
    const sparse = (await runGit(root, ['config', '--type=bool', '--get', 'core.sparseCheckout'], { signal })).stdout.trim() === 'true' ? ['--sparse'] : [];
    if (leftOut.length > 0) await gitOutput(root, ['--literal-pathspecs', 'rm', '-r', '--cached', '--force', '--quiet', '--ignore-unmatch', ...sparse, '--', ...leftOut], signal, env);
    await gitOutput(root, ['add', '--all', ...sparse, ...everything], signal, env);
    const tree = (await gitOutput(root, ['write-tree'], signal, env)).trim();
    if (!COMMIT_HASH.test(tree)) throw new GitFailure('git write-tree printed no tree');
    return tree;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function isMissingFile(cause: unknown): boolean {
  return (cause as NodeJS.ErrnoException).code === 'ENOENT';
}

async function copyIndex(from: string, to: string): Promise<void> {
  try {
    const { mtimeMs } = await stat(from);
    await copyFile(from, to);
    const seconds = Math.floor(mtimeMs / 1000);
    await utimes(to, seconds, seconds);
  } catch (cause) {
    if (!isMissingFile(cause)) throw cause;
  }
}

async function readRecord(recordPath: string): Promise<LastRunRecord | { readonly missing: string }> {
  let text: string;
  try {
    if ((await stat(recordPath)).size > MAX_RECORD_BYTES) return { missing: "the last run's record is too large to be one" };
    text = await readFile(recordPath, 'utf8');
  } catch (cause) {
    return { missing: isMissingFile(cause) ? 'no run has recorded the working tree yet' : `the last run's record could not be read (${errorMessage(cause)})` };
  }
  try {
    const document: unknown = JSON.parse(text);
    const currentSchema = isPlainObject(document) && document.schemaVersion === SCHEMA_VERSION;
    if (currentSchema && typeof document.configDigest === 'string' && CONFIG_DIGEST.test(document.configDigest) && isPlainObject(document.settled)) {
      const { configFile } = document;
      const named = configFile === undefined || (typeof configFile === 'string' && configFile !== '');
      const settled = Object.entries(document.settled).filter((entry): entry is [string, Settled] => isSettled(entry[1]));
      if (named && Object.keys(document).length === (configFile === undefined ? 3 : 4) && settled.length === Object.keys(document.settled).length) {
        return { configDigest: document.configDigest, configFile, settled: new Map(settled) };
      }
    }
  } catch {
  }
  return { missing: `the last run's record is not a ${SCHEMA_VERSION} document` };
}

function isSettled(value: unknown): value is Settled {
  return isPlainObject(value) && Object.keys(value).length === 2 && typeof value.testId === 'string' && value.testId !== '' && typeof value.tree === 'string' && COMMIT_HASH.test(value.tree);
}

export function unchangedSinceLastRun(candidates: readonly TestFilterCandidate[], pairs: readonly TestTargetPair[], measured: SinceLastRun): readonly TestFilterCandidate[] {
  const changed = new Set<string>();
  for (const { test, target, agent, disposition } of pairs) {
    if (test.kind !== 'test' || disposition !== 'run') continue;
    if (measured.settled.get(resultId(test.id, target.name, agent))?.tree !== measured.tree) changed.add(test.id);
  }
  return candidates.filter((candidate) => !changed.has(candidate.id));
}

export interface RunOwes {
  readonly pairs: readonly TestTargetPair[];
  readonly failedSkips: ReadonlySet<string>;
}

export function failedSkipIds(results: readonly ResultRecord[], serialGroups: readonly SerialGroupRecord[]): ReadonlySet<string> {
  const groups = new Map(serialGroups.map((group) => [group.id, group]));
  return new Set(results.filter((result) => failureBeforeSkip(result, (id) => groups.get(id)) !== undefined).map((result) => resultId(result.test.id, result.target.name, result.agent)));
}

function owedIds(document: Report1Document, owes: RunOwes): ReadonlySet<string> {
  const { results, serialGroups, errors } = document.run;
  const owed = new Set([...lastFailedIds(document), ...owes.failedSkips]);
  const unplaced = errors.some((error) => !isSuiteHookFailure(error) && error.code !== 'RUN_TIMEOUT');
  const uncleaned = new Set(serialGroups.filter((group) => group.attempts.some((attempt) => attempt.cleanup === 'failed')).map((group) => group.id));
  const reported = new Set<string>();
  for (const result of results) {
    if (result.selected === false) continue;
    const id = resultId(result.testId, result.targetId, result.agent);
    reported.add(id);
    const settles = result.status === 'passed' || result.status === 'flaky' || (result.status === 'skipped' && skippedItself(result.skip?.cause));
    const cleaned = !result.attempts.some((attempt) => attempt.cleanup === 'failed') && !(result.serialGroupId !== undefined && uncleaned.has(result.serialGroupId));
    if (!cleaned || (result.kind === 'test' && (unplaced || !settles))) owed.add(id);
  }
  const owedSessions = new Set<string>();
  for (const { test, target, agent } of owes.pairs) {
    if (test.kind === 'setup' && owed.has(resultId(test.id, target.name, agent))) for (const session of test.sessions) owedSessions.add(`${target.name}\0${session}`);
  }
  for (const { test, target, agent, options, disposition } of owes.pairs) {
    if (test.kind !== 'test') continue;
    const id = resultId(test.id, target.name, agent);
    const unreported = disposition === 'run' && (unplaced || !reported.has(id));
    if (unreported || consumedSessions(options).some((session) => owedSessions.has(`${target.name}\0${session}`))) owed.add(id);
  }
  return owed;
}

function settledAfter(measured: SinceLastRun, document: Report1Document, collected: ReadonlySet<string>, owes: RunOwes): SettledTests {
  const settled = new Map([...measured.settled].filter(([, { testId }]) => collected.has(testId)));
  for (const result of document.run.results) {
    if (result.kind !== 'test') continue;
    const id = resultId(result.testId, result.targetId, result.agent);
    if (result.selected !== false) settled.set(id, { testId: result.testId, tree: measured.tree });
    else if (isOffTarget(result.skip?.cause)) settled.delete(id);
  }
  for (const id of owedIds(document, owes)) settled.delete(id);
  return settled;
}

export async function recordSinceLastRun(recordPath: string, measured: SinceLastRun | undefined, document: Report1Document, collected: ReadonlySet<string>, owes: RunOwes): Promise<void> {
  try {
    if (measured !== undefined) {
      const { configDigest, configFile } = measured;
      return await writeRecord(recordPath, { configDigest, configFile, settled: settledAfter(measured, document, collected, owes) });
    }
    const record = await readRecord(recordPath);
    if ('missing' in record) return;
    const owed = [...owedIds(document, owes)].filter((id) => record.settled.has(id));
    if (owed.length === 0) return;
    const settled = new Map(record.settled);
    for (const id of owed) settled.delete(id);
    await writeRecord(recordPath, { ...record, settled });
  } catch (cause) {
    process.stderr.write(`e2e: the --since-last-run record could not be written: ${errorMessage(cause)}\n`);
  }
}

async function writeRecord(recordPath: string, record: LastRunRecord): Promise<void> {
  const entries = [...record.settled].toSorted(([a], [b]) => compareCodePoints(a, b));
  const { configDigest, configFile } = record;
  await writeJsonReport(recordPath, { schemaVersion: SCHEMA_VERSION, configDigest, ...(configFile === undefined ? {} : { configFile }), settled: Object.fromEntries(entries) });
}

import { describeValue } from '@e2e-dev/core/lib/config/validate';
import { ConfigurationError, E2EError } from '@e2e-dev/core/lib/internal/errors';
import { COMMIT_HASH, filesChanged, GIT_MAX_BUFFER, GitFailure, gitFailureText, gitOutput, repositoryRoot, runGit, withGitBudget } from '../internal/git.ts';
import { compareCodePoints } from '@e2e-dev/core/lib/internal/globs';
import { onDiskPath } from '@e2e-dev/core/lib/internal/paths';
import type { TestFilterChanges } from '../run-types.ts';

export function validateChangedSince(ref: unknown): void {
  if (ref !== undefined && typeof ref !== 'string') {
    throw new ConfigurationError('INVALID_CHANGED_SINCE', `--changed-since must name a git ref, such as origin/main; got ${describeValue(ref)}`);
  }
  if (ref !== undefined && (ref === '' || ref.startsWith('-'))) {
    throw new ConfigurationError('INVALID_CHANGED_SINCE', `--changed-since must name a git ref, such as origin/main; got ${JSON.stringify(ref)}`);
  }
}

interface ChangeOptions {
  readonly cwd: string;
  readonly changedSince: string;
  readonly signal: AbortSignal;
  readonly budgetMs?: number;
  readonly purpose?: string;
}

const GIT_BUDGET_MS = 30_000;

export function findChanges(options: ChangeOptions): Promise<TestFilterChanges> {
  const ref = options.changedSince;
  return withGitBudget(options.signal, options.budgetMs ?? GIT_BUDGET_MS, (signal) => lookUp(ref, options.cwd, signal), (failed) =>
    failed.kind === 'interrupted'
      ? new E2EError('interrupted', 'INTERRUPTED', `interrupted while finding ${options.purpose ?? 'the change the test filters judge'}`)
      : invalidChangedSince(`--changed-since ${JSON.stringify(ref)}: ${failed.why}`, failed.cause),
  );
}

async function lookUp(ref: string, cwd: string, signal: AbortSignal): Promise<TestFilterChanges> {
  const root = await repositoryRoot(cwd, signal);
  const quoted = JSON.stringify(ref);
  const commit = await commitOf(root, ref, signal);
  if (commit === undefined) throw invalidChangedSince(`--changed-since ${quoted} names no commit in this checkout; fetch it, such as with fetch-depth: 0 on actions/checkout or GIT_DEPTH: 0 on GitLab`);
  const base = await mergeBase(root, commit, signal);
  if (base === undefined) {
    throw invalidChangedSince(
      (await isShallow(root, signal))
        ? `--changed-since ${quoted} shares no history with HEAD in this checkout; fetch more history, such as git fetch --unshallow`
        : `--changed-since ${quoted} shares no history with HEAD: their histories are unrelated; name a ref on the history of HEAD`,
    );
  }
  return changesSince(root, base, signal);
}

async function changesSince(root: string, base: string, signal: AbortSignal): Promise<TestFilterChanges> {
  const [tracked, untracked] = await Promise.all([
    filesChanged(root, base, signal),
    gitOutput(root, ['ls-files', '--others', '--exclude-standard', '--full-name', '-z'], signal),
  ]);
  const files = [...new Set([...tracked, ...untracked.split('\0').filter((file) => file !== '' && !file.endsWith('/'))])].toSorted(compareCodePoints);
  return Object.freeze({ base, root: onDiskPath(root), files: Object.freeze(files) });
}

async function commitOf(root: string, rev: string, signal: AbortSignal): Promise<string | undefined> {
  const found = await runGit(root, ['rev-parse', '--verify', '--quiet', rev], { signal, maxBuffer: GIT_MAX_BUFFER });
  const object = found.stdout.trim();
  if (found.exitCode !== 0 || !COMMIT_HASH.test(object)) return undefined;
  const peeled = await runGit(root, ['rev-parse', '--verify', '--quiet', `${object}^{commit}`], { signal, maxBuffer: GIT_MAX_BUFFER });
  const commit = peeled.stdout.trim();
  return peeled.exitCode === 0 && COMMIT_HASH.test(commit) ? commit : undefined;
}

async function mergeBase(root: string, commit: string, signal: AbortSignal): Promise<string | undefined> {
  const result = await runGit(root, ['merge-base', commit, 'HEAD'], { signal, maxBuffer: GIT_MAX_BUFFER });
  if (result.exitCode === 1) return undefined;
  if (result.exitCode !== 0) throw new GitFailure(gitFailureText(['merge-base'], result));
  const base = result.stdout.trim();
  return COMMIT_HASH.test(base) ? base : undefined;
}

async function isShallow(root: string, signal: AbortSignal): Promise<boolean> {
  return (await gitOutput(root, ['rev-parse', '--is-shallow-repository'], signal)).trim() === 'true';
}

function invalidChangedSince(message: string, cause?: unknown): ConfigurationError {
  return new ConfigurationError('INVALID_CHANGED_SINCE', message, cause === undefined ? {} : { cause });
}

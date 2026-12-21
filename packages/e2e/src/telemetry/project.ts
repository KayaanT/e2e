import { COMMIT_HASH, git } from '../internal/git.ts';
import { sha256Hex } from '@e2e-dev/core/lib/internal/ids';

async function rootCommit(cwd: string): Promise<string | undefined> {
  const [shallow, roots] = await Promise.all([
    git(cwd, ['rev-parse', '--is-shallow-repository']),
    git(cwd, ['rev-list', '--max-parents=0', 'HEAD']),
  ]);
  if (shallow !== 'false' || roots === undefined) return undefined;
  return roots
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => COMMIT_HASH.test(line))
    .toSorted()[0];
}

export async function anonymousProjectId(projectRoot: string): Promise<string | undefined> {
  const commit = await rootCommit(projectRoot);
  return commit === undefined ? undefined : sha256Hex(`git\n${commit}`);
}

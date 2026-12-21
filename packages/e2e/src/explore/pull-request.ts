import { githubPullRequestPayload } from '../internal/github-event.ts';

export interface PullRequest {
  readonly number: string | undefined;
  readonly title: string;
  readonly body: string;
}

export async function readPullRequest(env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<PullRequest | undefined> {
  if (env['GITHUB_ACTIONS'] === 'true') return githubPullRequest(env, signal);
  if (env['GITLAB_CI'] === 'true') return gitlabMergeRequest(env);
  return undefined;
}

async function githubPullRequest(env: NodeJS.ProcessEnv, signal: AbortSignal | undefined): Promise<PullRequest | undefined> {
  const pr = await githubPullRequestPayload(env, signal);
  if (pr === undefined || typeof pr['title'] !== 'string') return undefined;
  const number = pr['number'];
  return {
    number: typeof number === 'number' && Number.isSafeInteger(number) ? `#${number}` : undefined,
    title: pr['title'],
    body: typeof pr['body'] === 'string' ? pr['body'] : '',
  };
}

function gitlabMergeRequest(env: NodeJS.ProcessEnv): PullRequest | undefined {
  const title = env['CI_MERGE_REQUEST_TITLE'];
  if (title === undefined || title === '') return undefined;
  const iid = env['CI_MERGE_REQUEST_IID'];
  return { number: iid !== undefined && /^\d+$/u.test(iid) ? `!${iid}` : undefined, title, body: env['CI_MERGE_REQUEST_DESCRIPTION'] ?? '' };
}

import { readFile, stat } from 'node:fs/promises';
import { isRecord } from '@e2e-dev/core/lib/internal/objects';

const PULL_REQUEST_EVENTS: ReadonlySet<string> = new Set(['pull_request', 'pull_request_target']);

const MAX_EVENT_BYTES = 8 * 1024 * 1024;

export async function githubPullRequestPayload(env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
  const eventPath = env['GITHUB_EVENT_PATH'];
  if (!PULL_REQUEST_EVENTS.has(env['GITHUB_EVENT_NAME'] ?? '') || eventPath === undefined || eventPath === '') return undefined;
  let payload: unknown;
  try {
    if ((await stat(eventPath)).size > MAX_EVENT_BYTES) return undefined;
    payload = JSON.parse(await readFile(eventPath, { encoding: 'utf8', ...(signal === undefined ? {} : { signal }) }));
  } catch {
    return undefined;
  }
  const pullRequest = isRecord(payload) ? payload['pull_request'] : undefined;
  return isRecord(pullRequest) ? pullRequest : undefined;
}

import { isRecord } from './json.ts';

export interface ActionsContext {
  readonly repository: string;
  readonly serverUrl: string;
  readonly apiUrl: string;
  readonly runUrl: string;
  readonly eventName: string;
  readonly workflow: string;
  readonly job: string;
  readonly sha: string | undefined;
  readonly pullRequestHeadSha: string | undefined;
  readonly pullRequest: number | undefined;
  readonly token: string | undefined;
  readonly stepSummaryPath: string | undefined;
  readonly workspace: string | undefined;
}

export interface ActionsDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly readFile: (file: string) => Promise<string>;
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const raw = env[name];
  return raw === undefined || raw.trim() === '' ? undefined : raw.trim();
}

interface PullRequestEvent {
  readonly number: number | undefined;
  readonly headSha: string | undefined;
}

function pullRequestNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

async function readEvent(path: string | undefined, deps: ActionsDeps): Promise<PullRequestEvent | undefined> {
  if (path === undefined) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(await deps.readFile(path));
  } catch {
    return undefined;
  }
  if (!isRecord(payload)) return undefined;
  const pull = payload['pull_request'];
  if (isRecord(pull)) {
    const head = pull['head'];
    return {
      number: pullRequestNumber(pull['number']),
      headSha: isRecord(head) && typeof head['sha'] === 'string' ? head['sha'] : undefined,
    };
  }
  const issue = payload['issue'];
  if (isRecord(issue) && isRecord(issue['pull_request'])) {
    return { number: pullRequestNumber(issue['number']), headSha: undefined };
  }
  return undefined;
}

function pullFromRef(ref: string | undefined): number | undefined {
  const match = ref === undefined ? null : /^refs\/pull\/(\d+)\//.exec(ref);
  return match === null ? undefined : pullRequestNumber(Number(match[1]));
}

export async function detectActions(deps: ActionsDeps): Promise<ActionsContext | undefined> {
  const value = (name: string): string | undefined => envValue(deps.env, name);
  if (value('GITHUB_ACTIONS') === undefined) return undefined;
  const required = (name: string): string => {
    const found = value(name);
    if (found === undefined) throw new Error(`GITHUB_ACTIONS is set but ${name} is not`);
    return found;
  };

  const repository = required('GITHUB_REPOSITORY');
  const serverUrl = (value('GITHUB_SERVER_URL') ?? 'https://github.com').replace(/\/+$/, '');
  const event = await readEvent(value('GITHUB_EVENT_PATH'), deps);

  return {
    repository,
    serverUrl,
    apiUrl: (value('GITHUB_API_URL') ?? 'https://api.github.com').replace(/\/+$/, ''),
    runUrl: `${serverUrl}/${repository}/actions/runs/${required('GITHUB_RUN_ID')}`,
    eventName: required('GITHUB_EVENT_NAME'),
    workflow: required('GITHUB_WORKFLOW'),
    job: required('GITHUB_JOB'),
    sha: event === undefined ? value('GITHUB_SHA') : event.headSha,
    pullRequestHeadSha: event?.headSha,
    pullRequest: event?.number ?? pullFromRef(value('GITHUB_REF')),
    token: value('GITHUB_TOKEN') ?? value('GH_TOKEN'),
    stepSummaryPath: value('GITHUB_STEP_SUMMARY'),
    workspace: value('GITHUB_WORKSPACE'),
  };
}

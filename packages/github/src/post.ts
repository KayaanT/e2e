import { isRecord } from './json.ts';

interface RequestParams {
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
  readonly apiUrl: string;
  readonly token: string;
}

export interface PostParams extends RequestParams {
  readonly repository: string;
  readonly pullRequest: number;
  readonly marker: string;
  readonly body: string;
}

export interface ArtifactParams extends RequestParams {
  readonly serverUrl: string;
  readonly repository: string;
  readonly pullRequest: number;
  readonly type: 'embedded_html' | 'generic';
  readonly name: string;
  readonly body: string;
  readonly commitOid?: string;
}

const PER_PAGE = 100;
const MAX_PAGES = 100;
const USER_AGENT = '@e2e-dev/github';
const INTEGRATION_REFUSAL = 'Resource not accessible by integration';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT';

function send(params: RequestParams, method: Method, route: string, body?: unknown): Promise<Response> {
  return params.fetch(`${params.apiUrl}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${params.token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': USER_AGENT,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: params.signal,
  });
}

async function bodyStart(response: Response): Promise<string> {
  return (await response.text().catch(() => '')).slice(0, 200);
}

function unexpected(response: Response, method: Method, route: string, detail: string): Error {
  return new Error(`GitHub responded ${response.status} to ${method} ${route}${detail === '' ? '' : `: ${detail}`}`);
}

function isRateLimited(response: Response, detail: string): boolean {
  if (response.status === 429) return true;
  return (
    response.status === 403 &&
    (response.headers.get('x-ratelimit-remaining') === '0' ||
      response.headers.has('retry-after') ||
      /secondary rate limit/i.test(detail))
  );
}

async function commonRefusal(response: Response, method: Method, route: string): Promise<Error | string> {
  if (response.status === 401) return new Error('GitHub rejected the token (GITHUB_TOKEN or GH_TOKEN)');
  const detail = await bodyStart(response);
  if (isRateLimited(response, detail)) {
    return new Error(`GitHub rate limited ${method} ${route}; wait for the rate-limit reset or Retry-After before rerunning the job`);
  }
  return detail;
}

async function failure(params: PostParams, response: Response, method: Method, route: string): Promise<Error> {
  const detail = await commonRefusal(response, method, route);
  if (detail instanceof Error) return detail;
  if (response.status === 403 || response.status === 404) {
    return new Error(
      `the token cannot comment on ${params.repository}#${params.pullRequest}: a pull request from a fork runs with a read-only token, and the job needs \`permissions: pull-requests: write\``,
    );
  }
  return unexpected(response, method, route, detail);
}

async function request(params: PostParams, method: Method, route: string, body?: unknown): Promise<unknown> {
  const response = await send(params, method, route, body);
  if (response.ok) return response.json().catch(() => undefined);
  throw await failure(params, response, method, route);
}

type Author = (user: Record<string, unknown>) => boolean;

async function tokenAuthor(params: PostParams): Promise<Author> {
  const response = await send(params, 'GET', '/user');
  if (response.ok) {
    const user: unknown = await response.json().catch(() => undefined);
    if (!isRecord(user) || typeof user['login'] !== 'string') throw new Error('GitHub answered GET /user without a login');
    const login = user['login'].toLowerCase();
    return (author) => typeof author['login'] === 'string' && author['login'].toLowerCase() === login;
  }
  if (response.status === 403) {
    const refusal: unknown = await response.clone().json().catch(() => undefined);
    if (isRecord(refusal) && refusal['message'] === INTEGRATION_REFUSAL) return (author) => author['type'] === 'Bot';
  }
  if (response.status === 401) throw await failure(params, response, 'GET', '/user');
  throw unexpected(response, 'GET', '/user', await bodyStart(response));
}

function carriesMarker(body: string, marker: string): boolean {
  const end = body.indexOf('\n');
  const firstLine = end === -1 ? body : body.slice(0, end);
  return firstLine.replace(/\r$/, '') === marker;
}

async function findComment(params: PostParams, issue: string, author: Author): Promise<number | undefined> {
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const comments = await request(params, 'GET', `${issue}/comments?per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(comments)) throw new Error('GitHub answered the comment list with a body that is not a list');
    const found: unknown = comments.find(
      (comment: unknown) =>
        isRecord(comment) &&
        isRecord(comment['user']) &&
        author(comment['user']) &&
        typeof comment['body'] === 'string' &&
        carriesMarker(comment['body'], params.marker),
    );
    if (isRecord(found) && typeof found['id'] === 'number') return found['id'];
    if (comments.length < PER_PAGE) return undefined;
  }
  return undefined;
}

export async function upsertComment(params: PostParams): Promise<string> {
  const issue = `/repos/${params.repository}/issues/${params.pullRequest}`;
  const existing = await findComment(params, issue, await tokenAuthor(params));
  const created =
    existing === undefined
      ? await request(params, 'POST', `${issue}/comments`, { body: params.body })
      : await request(params, 'PATCH', `/repos/${params.repository}/issues/comments/${existing}`, { body: params.body });
  if (!isRecord(created) || typeof created['html_url'] !== 'string') {
    throw new Error('GitHub answered the comment without its html_url');
  }
  return created['html_url'];
}

const FULL_COMMIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

function withDetail(message: string, detail: string): string {
  return detail === '' ? message : `${message} (${detail})`;
}

async function artifactFailure(params: ArtifactParams, response: Response, route: string): Promise<Error> {
  const detail = await commonRefusal(response, 'PUT', route);
  if (detail instanceof Error) return detail;
  const messages: Record<number, string> = {
    403: `the token cannot publish pull request artifacts on ${params.repository}#${params.pullRequest}: a pull request from a fork runs with a read-only token, and the job needs \`permissions: pull-requests: write\``,
    404: `could not publish pull request artifact on ${params.repository}#${params.pullRequest}: pull request artifacts may not be available on this host, or the token lacks \`permissions: pull-requests: write\``,
    409: `conflict publishing pull request artifact "${params.name}" on ${params.repository}#${params.pullRequest} (for example, an artifact with this name already exists with a different type)`,
    413: `pull request artifact "${params.name}" is too large for ${params.repository}#${params.pullRequest}; try htmlReport({ media: 'none' }) or omit embedded videos`,
  };
  const message = messages[response.status];
  if (message !== undefined) return new Error(withDetail(message, detail));
  return unexpected(response, 'PUT', route, detail);
}

export async function upsertArtifact(params: ArtifactParams): Promise<string> {
  const route = `/repos/${params.repository}/pulls/${params.pullRequest}/artifacts/${encodeURIComponent(params.name)}`;
  const commitOid = params.commitOid !== undefined && FULL_COMMIT_OID.test(params.commitOid) ? params.commitOid.toLowerCase() : undefined;
  const payload = {
    type: params.type,
    body: params.body,
    ...(commitOid === undefined ? {} : { commit_oid: commitOid }),
  };
  const response = await send(params, 'PUT', route, payload);
  if (!response.ok) throw await artifactFailure(params, response, route);
  const created: unknown = await response.json().catch(() => undefined);
  if (isRecord(created) && typeof created['number'] === 'number' && Number.isInteger(created['number']) && created['number'] > 0) {
    return `${params.serverUrl}/${params.repository}/pull/${params.pullRequest}/artifacts/${created['number']}`;
  }
  throw new Error('GitHub answered the pull request artifact without its number');
}

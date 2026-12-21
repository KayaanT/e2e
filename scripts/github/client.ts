const API = 'https://api.github.com';

const BOT_LOGIN = 'github-actions[bot]';

interface Init {
  method?: string;
  body?: unknown;
}

function env(): { token: string; repo: string } {
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) {
    process.stderr.write('GITHUB_TOKEN and GITHUB_REPOSITORY are required\n');
    process.exit(2);
  }
  return { token, repo };
}

async function request(path: string, init: Init = {}): Promise<unknown> {
  const { token } = env();
  const response = await fetch(`${API}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status} ${await response.text()}`);
  return response.status === 204 ? undefined : response.json();
}

export function rest(path: string, init: Init = {}): Promise<unknown> {
  return request(`/repos/${env().repo}${path}`, init);
}

export async function graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const [owner, name] = env().repo.split('/');
  const result = (await request('/graphql', { method: 'POST', body: { query, variables: { owner, name, ...variables } } })) as {
    data?: T;
    errors?: { message: string }[];
  };
  if (result.errors?.length) throw new Error(result.errors.map(({ message }) => message).join('; '));
  if (result.data === undefined) throw new Error('GraphQL response without data');
  return result.data;
}

export async function addLabel(number: number, label: string): Promise<void> {
  await rest(`/issues/${number}/labels`, { method: 'POST', body: { labels: [label] } });
}

export interface LabelSpec {
  readonly name: string;
  readonly color: string;
  readonly description: string;
}

export async function ensureLabel({ name, color, description }: LabelSpec): Promise<void> {
  try {
    await rest('/labels', { method: 'POST', body: { name, color, description } });
  } catch (error) {
    if (!String(error).includes(': 422 ')) throw error;
    await rest(`/labels/${encodeURIComponent(name)}`, { method: 'PATCH', body: { color, description } });
  }
}

export async function removeLabel(number: number, label: string): Promise<void> {
  try {
    await rest(`/issues/${number}/labels/${encodeURIComponent(label)}`, { method: 'DELETE' });
  } catch (error) {
    if (!String(error).includes(': 404 ')) throw error;
  }
}

export async function issueLabels(number: number): Promise<string[]> {
  const all: string[] = [];
  for (let page = 1; ; page++) {
    const batch = (await rest(`/issues/${number}/labels?per_page=100&page=${page}`)) as { name: string }[];
    all.push(...batch.map(({ name }) => name));
    if (batch.length < 100) return all;
  }
}

export async function pullRequestFiles<T = { filename: string; additions: number; deletions: number }>(number: number): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const batch = (await rest(`/pulls/${number}/files?per_page=100&page=${page}`)) as T[];
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

export interface Comment {
  id: number;
  body: string;
  created_at: string;
  user: { login: string } | null;
}

export async function markerComment(number: number, marker: string): Promise<Comment | undefined> {
  for (let page = 1; ; page++) {
    const batch = (await rest(`/issues/${number}/comments?per_page=100&page=${page}`)) as Comment[];
    const found = batch.find(({ body, user }) => user?.login === BOT_LOGIN && body.includes(marker));
    if (found !== undefined || batch.length < 100) return found;
  }
}

export async function setMarkerComment(number: number, marker: string, body: string | undefined): Promise<void> {
  const existing = await markerComment(number, marker);
  if (body === undefined) {
    if (existing !== undefined) await rest(`/issues/comments/${existing.id}`, { method: 'DELETE' });
  } else if (existing === undefined) {
    await rest(`/issues/${number}/comments`, { method: 'POST', body: { body } });
  } else if (existing.body !== body) {
    await rest(`/issues/comments/${existing.id}`, { method: 'PATCH', body: { body } });
  }
}

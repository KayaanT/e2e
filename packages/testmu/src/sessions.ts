import { ConfigurationError } from 'e2e/engine';
import type { TestmuCredentials } from './credentials.ts';

const DEFAULT_API_ENDPOINT = 'https://mobile-api.lambdatest.com/mobile-automation/api/v1';

const REQUEST_TIMEOUT_MS = 15_000;

const PAGE_SIZE = 50;

const MAX_PAGES = 10;

export interface SessionRef {
  readonly build: string;
  readonly sessionName: string;
}

export function testmuApiEndpoint(env: Readonly<Record<string, string | undefined>>): string {
  const override = env['TESTMU_API_ENDPOINT']?.trim();
  if (override === undefined || override === '') return DEFAULT_API_ENDPOINT;
  if (!URL.canParse(override) || !/^https?:$/.test(new URL(override).protocol)) throw new ConfigurationError('INVALID_CONFIG', 'TESTMU_API_ENDPOINT is not an http(s) URL');
  const url = new URL(override);
  if (url.username !== '' || url.password !== '') {
    throw new ConfigurationError('INVALID_CONFIG', 'TESTMU_API_ENDPOINT must not carry a username or password; set LT_USERNAME and LT_ACCESS_KEY instead');
  }
  let end = override.length;
  while (override[end - 1] === '/') end -= 1;
  return override.slice(0, end);
}

export interface FoundSession {
  readonly id: string;
  readonly startedAt: string | undefined;
}

export async function findSession(endpoint: string, credentials: TestmuCredentials, { build, sessionName }: SessionRef, signal: AbortSignal): Promise<FoundSession> {
  const auth = basicAuth(credentials);
  const what = `TestMu AI session lookup for build ${JSON.stringify(build)}`;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = new URL(`${endpoint}/sessions`);
    url.searchParams.set('build', build);
    url.searchParams.set('username', credentials.username);
    url.searchParams.set('limit', String(PAGE_SIZE));
    url.searchParams.set('offset', String(page * PAGE_SIZE));
    const body = await getJson(url, auth, signal, what);
    const rows = body['data'] ?? [];
    if (!Array.isArray(rows)) throw new Error(`${what} failed: no session list in the response`);
    for (const row of rows) {
      const { name, test_id: id, start_timestamp: start } = asRecord(row) ?? {};
      if (name === sessionName && typeof id === 'string' && id !== '') return { id, startedAt: utcTimestamp(start) };
    }
    if (rows.length < PAGE_SIZE) break;
  }
  throw new Error(`TestMu AI has no session named ${JSON.stringify(sessionName)} in build ${JSON.stringify(build)}`);
}

export async function sessionVideoUrl(endpoint: string, credentials: TestmuCredentials, id: string, { build, sessionName }: SessionRef, signal: AbortSignal): Promise<string> {
  const what = `TestMu AI session ${id} (${JSON.stringify(sessionName)}, build ${JSON.stringify(build)})`;
  const body = await getJson(new URL(`${endpoint}/sessions/${encodeURIComponent(id)}`), basicAuth(credentials), signal, `${what} details`);
  const details = asRecord(body['data']);
  const videoUrl = details?.['video_url'];
  if (typeof videoUrl !== 'string' || !isHttpUrl(videoUrl)) throw new Error(`${what} reports no video URL`);
  return videoUrl;
}

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})?$/;

function utcTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = TIMESTAMP.exec(value.trim());
  if (match === null) return undefined;
  const [, date, time, zone] = match;
  const ms = Date.parse(`${date}T${time}${zone ?? 'Z'}`);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

function basicAuth({ username, accessKey }: TestmuCredentials): string {
  return `Basic ${Buffer.from(`${username}:${accessKey}`).toString('base64')}`;
}

async function getJson(url: URL, auth: string, signal: AbortSignal, what: string): Promise<Record<string, unknown>> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, { headers: { Authorization: auth, Accept: 'application/json' }, signal: AbortSignal.any([signal, timeout.signal]) });
    text = await response.text();
  } catch (cause) {
    if (signal.aborted) throw new Error(`${what} cancelled`, { cause });
    if (timeout.signal.aborted) throw new Error(`${what} got no answer within ${REQUEST_TIMEOUT_MS / 1000} s`, { cause });
    throw new Error(`${what} failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  } finally {
    clearTimeout(timer);
  }
  let body: Record<string, unknown> | undefined;
  try {
    body = asRecord(JSON.parse(text));
  } catch {
    body = undefined;
  }
  if (body === undefined) throw new Error(`${what} failed: HTTP ${response.status}, not JSON`);
  if (!response.ok) {
    const message = body['message'];
    throw new Error(`${what} failed: HTTP ${response.status}${typeof message === 'string' && message !== '' ? ` (${message.slice(0, 200)})` : ''}`);
  }
  return body;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function isHttpUrl(value: string): boolean {
  return URL.canParse(value) && /^https?:$/.test(new URL(value).protocol);
}

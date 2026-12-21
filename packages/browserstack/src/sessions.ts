import { ConfigurationError } from 'e2e/engine';
import type { BrowserStackCredentials } from './credentials.ts';

const DEFAULT_API_ENDPOINT = 'https://api-cloud.browserstack.com/app-automate';

const REQUEST_TIMEOUT_MS = 15_000;

const UPLOAD_TIMEOUT_MS = 300_000;

const PAGE_SIZE = 50;

const MAX_PAGES = 10;

export interface SessionRef {
  readonly build: string;
  readonly sessionName: string;
}

export function browserstackApiEndpoint(env: Readonly<Record<string, string | undefined>>): string {
  const override = env['BROWSERSTACK_API_ENDPOINT']?.trim();
  if (override === undefined || override === '') return DEFAULT_API_ENDPOINT;
  if (!URL.canParse(override) || !/^https?:$/.test(new URL(override).protocol)) throw new ConfigurationError('INVALID_CONFIG', 'BROWSERSTACK_API_ENDPOINT is not an http(s) URL');
  const url = new URL(override);
  if (url.search !== '' || url.hash !== '') throw new ConfigurationError('INVALID_CONFIG', 'BROWSERSTACK_API_ENDPOINT must not carry a query or fragment');
  if (url.username !== '' || url.password !== '') {
    throw new ConfigurationError('INVALID_CONFIG', 'BROWSERSTACK_API_ENDPOINT must not carry a username or password; set BROWSERSTACK_USERNAME and BROWSERSTACK_ACCESS_KEY instead');
  }
  let end = override.length;
  while (override[end - 1] === '/') end -= 1;
  return override.slice(0, end);
}

export interface FoundSession {
  readonly id: string;
  readonly startedAt: string | undefined;
  readonly videoUrl: string | undefined;
}

export async function findSession(endpoint: string, credentials: BrowserStackCredentials, { build, sessionName }: SessionRef, signal: AbortSignal): Promise<FoundSession> {
  const auth = basicAuth(credentials);
  const what = `BrowserStack session lookup in build ${JSON.stringify(build)}`;
  for (const buildId of await findBuilds(endpoint, auth, build, signal)) {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const rows = await getRows(listUrl(`${endpoint}/builds/${encodeURIComponent(buildId)}/sessions.json`, page), auth, signal, what);
      for (const row of rows) {
        const session = asRecord(asRecord(row)?.['automation_session']);
        const id = session?.['hashed_id'];
        if (session?.['name'] === sessionName && typeof id === 'string' && id !== '') {
          const video = session['video_url'];
          return { id, startedAt: utcTimestamp(session['created_at']), videoUrl: typeof video === 'string' && isHttpUrl(video) ? video : undefined };
        }
      }
      if (rows.length < PAGE_SIZE) break;
    }
  }
  throw new Error(`BrowserStack has no session named ${JSON.stringify(sessionName)} in build ${JSON.stringify(build)}`);
}

export async function uploadAppFromUrl(endpoint: string, credentials: BrowserStackCredentials, url: string, signal: AbortSignal): Promise<string> {
  const form = new FormData();
  form.set('url', url);
  const body = asRecord(await request(new URL(`${endpoint}/upload`), basicAuth(credentials), signal, 'BrowserStack app upload from a URL', { timeoutMs: UPLOAD_TIMEOUT_MS, form, hide: url }));
  const appUrl = body?.['app_url'];
  if (typeof appUrl !== 'string' || !appUrl.startsWith('bs://')) throw new Error('BrowserStack app upload from a URL failed: no bs:// app id in the response');
  return appUrl;
}

function redact(message: string, url: string): string {
  const query = URL.canParse(url) ? new URL(url).search.slice(1) : '';
  return [url, encodeURIComponent(url), query, encodeURIComponent(query)]
    .filter((secret) => secret !== '')
    .reduce((text, secret) => text.split(secret).join('<app URL>'), message);
}

function redactedError(cause: unknown, url: string): Error {
  return new Error(redact(cause instanceof Error ? cause.message : String(cause), url));
}

function withCause(message: string, cause: Error): Error {
  return new Error(message, { cause });
}

async function findBuilds(endpoint: string, auth: string, build: string, signal: AbortSignal): Promise<string[]> {
  const what = `BrowserStack build lookup for ${JSON.stringify(build)}`;
  const ids: string[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const rows = await getRows(listUrl(`${endpoint}/builds.json`, page), auth, signal, what);
    for (const row of rows) {
      const found = asRecord(asRecord(row)?.['automation_build']);
      const id = found?.['hashed_id'];
      if (found?.['name'] === build && typeof id === 'string' && id !== '') ids.push(id);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  if (ids.length > 0) return ids;
  throw new Error(`BrowserStack has no build named ${JSON.stringify(build)}`);
}

function listUrl(base: string, page: number): URL {
  const url = new URL(base);
  url.searchParams.set('limit', String(PAGE_SIZE));
  url.searchParams.set('offset', String(page * PAGE_SIZE));
  return url;
}

function utcTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const text = value.trim();
  const ms = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

function basicAuth({ username, accessKey }: BrowserStackCredentials): string {
  return `Basic ${Buffer.from(`${username}:${accessKey}`).toString('base64')}`;
}

async function getRows(url: URL, auth: string, signal: AbortSignal, what: string): Promise<unknown[]> {
  const body = await request(url, auth, signal, what, { timeoutMs: REQUEST_TIMEOUT_MS });
  if (!Array.isArray(body)) throw new Error(`${what} failed: no list in the response`);
  const rows: unknown[] = body;
  return rows;
}

interface RequestOptions {
  readonly timeoutMs: number;
  readonly form?: FormData;
  readonly hide?: string;
}

async function request(url: URL, auth: string, signal: AbortSignal, what: string, { timeoutMs, form, hide }: RequestOptions): Promise<unknown> {
  const clean = (text: string) => (hide === undefined ? text : redact(text, hide));
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  const failureReason = (cause: unknown): string => {
    if (signal.aborted) return 'cancelled';
    if (timeout.signal.aborted) return `got no answer within ${timeoutMs / 1000} s`;
    return `failed: ${clean(cause instanceof Error ? cause.message : String(cause))}`;
  };
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      ...(form === undefined ? {} : { method: 'POST', body: form }),
      headers: { Authorization: auth, Accept: 'application/json' },
      signal: AbortSignal.any([signal, timeout.signal]),
    });
    text = await response.text();
  } catch (cause) {
    const failure = failureReason(cause);
    if (hide === undefined) throw new Error(`${what} ${failure}`, { cause });
    throw withCause(`${what} ${failure}`, redactedError(cause, hide));
  } finally {
    clearTimeout(timer);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${what} failed: HTTP ${response.status}, not JSON`);
  }
  if (!response.ok) {
    const message = asRecord(body)?.['message'] ?? asRecord(body)?.['error'];
    throw new Error(`${what} failed: HTTP ${response.status}${typeof message === 'string' && message !== '' ? ` (${clean(message).slice(0, 200)})` : ''}`);
  }
  return body;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function isHttpUrl(value: string): boolean {
  return URL.canParse(value) && /^https?:$/.test(new URL(value).protocol);
}

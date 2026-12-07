/**
 * The HTTP layer every Revyl client shares: authenticated JSON calls to
 * Revyl's API, the error they fail with, and the retry of a call that never
 * reached Revyl. Every call is bounded by its caller's signal.
 */

import { createRequire } from 'node:module';
import type { RevylCredentials } from './credentials.ts';

export const DEFAULT_API_URL = 'https://backend.revyl.ai';
const CONTROL_TIMEOUT_MS = 60_000;
const ATTEMPTS = 3;
// Revyl's edge refuses requests without a client user agent.
const USER_AGENT = `e2e-revyl/${(createRequire(import.meta.url)('../package.json') as { version: string }).version}`;

export interface JsonOptions {
  readonly timeoutMs?: number | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

/** One HTTP failure from Revyl, with the path's ids masked. */
export class RevylHttpError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    readonly detail: string,
  ) {
    super(`Revyl ${path} answered ${status}: ${detail}`);
    this.name = 'RevylHttpError';
  }
}

export class RevylApi {
  readonly #apiUrl: string;
  readonly #apiKey: string;

  constructor(credentials: RevylCredentials) {
    this.#apiUrl = (credentials.apiUrl ?? DEFAULT_API_URL).replace(/(?<![/])[/]+$/, '');
    this.#apiKey = credentials.apiKey;
  }

  /** Sends `body` as JSON and resolves with the parsed answer, `undefined` for an empty one; a non-2xx answer, a redirect included, throws `RevylHttpError`. */
  async json(method: string, path: string, body: unknown, signal: AbortSignal, options: JsonOptions = {}): Promise<unknown> {
    const response = await fetch(`${this.#apiUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.#apiKey}`,
        'User-Agent': USER_AGENT,
        ...options.headers,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs ?? CONTROL_TIMEOUT_MS)]),
    });
    const text = await response.text();
    if (!response.ok) throw new RevylHttpError(response.status, path.replace(/[0-9a-f-]{36}/g, ':id'), errorDetail(text));
    return text === '' ? undefined : (JSON.parse(text) as unknown);
  }

  /** POSTs `body` as JSON and resolves with the response, its body still to read, for an answer Revyl streams; a non-2xx answer throws `RevylHttpError` as `json` does. */
  async stream(path: string, body: unknown, signal: AbortSignal, timeoutMs: number): Promise<Response> {
    const response = await fetch(`${this.#apiUrl}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.#apiKey}`, 'User-Agent': USER_AGENT, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (!response.ok) throw new RevylHttpError(response.status, path.replace(/[0-9a-f-]{36}/g, ':id'), errorDetail(await response.text()));
    return response;
  }
}

/** Runs a call again after a rate limit, a gateway error, or a dropped connection, none of which reached Revyl. */
export async function retry<T>(signal: AbortSignal, call: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      const transient = error instanceof RevylHttpError ? error.status === 429 || (error.status >= 502 && error.status <= 504) : error instanceof TypeError;
      if (!transient || signal.aborted || attempt >= ATTEMPTS) throw error;
    }
    await sleep(500 * attempt, signal);
  }
}

/** A JSON object's fields, or none for any other answer. */
export function fields(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Waits `ms`, ending early with the signal's own reason when it aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

/** The `detail` or `message` of an API error, or the start of the body. */
function errorDetail(body: string): string {
  try {
    const parsed = fields(JSON.parse(body));
    const detail = parsed.detail ?? parsed.message;
    if (detail !== undefined) return typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 300);
  } catch {
    // An edge error page, not JSON.
  }
  if (/^\s*</.test(body)) return "an HTML error page from Revyl's edge";
  return body.slice(0, 300).trim();
}

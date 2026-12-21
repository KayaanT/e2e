import { vi } from 'vitest';
import { CREDENTIALS_ENV } from '../../../../src/oauth/store.ts';
import type { OAuthCredentials } from '../../../../src/oauth/types.ts';

export function fakeJwt(payload: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(payload)}.sig`;
}

export async function echoUpstream(input: string | URL | Request): Promise<Response> {
  const request = input instanceof Request ? input : new Request(input);
  return new Response(JSON.stringify({ url: request.url, headers: Object.fromEntries(request.headers), body: await request.text() }));
}

export interface Echo {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

const realFetch = globalThis.fetch;

export function useVendor(afterEach: (fn: () => void) => void) {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  return (vendor: { url: string }, logins: Record<string, OAuthCredentials>): void => {
    vi.stubEnv(CREDENTIALS_ENV, JSON.stringify(logins));
    vi.stubEnv('OPENCODE_API_KEY', '');
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
      return realFetch(new URL(`${url.pathname}${url.search}`, vendor.url), {
        method: request.method,
        headers: request.headers,
        signal: request.signal,
        ...(body === undefined ? {} : { body }),
      });
    });
  };
}

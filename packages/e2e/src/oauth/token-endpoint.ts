import { z } from 'zod';
import { USER_AGENT } from '@e2e-dev/core/lib/internal/client-identity';
import { OAuthError, describeResponse, readJsonBody, type OAuthErrorCode } from './errors.ts';

const TokenResponseSchema = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().optional().catch(undefined),
  id_token: z.string().optional().catch(undefined),
  expires_in: z.unknown().optional(),
});

export type TokenResponse = z.infer<typeof TokenResponseSchema>;

export async function postCredential(url: string, contentType: string, body: string, signal?: AbortSignal): Promise<Response> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': contentType, accept: 'application/json', 'user-agent': USER_AGENT },
    body,
    redirect: 'manual',
    ...(signal === undefined ? {} : { signal }),
  });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new OAuthError('FLOW_FAILED', `${new URL(url).origin} answered a token request with a redirect (${response.status}), which was not followed`);
  }
  return response;
}

export function postForm(url: string, params: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  return postCredential(url, 'application/x-www-form-urlencoded', new URLSearchParams(params).toString(), signal);
}

export async function requestTokens(
  vendor: string,
  url: string,
  params: Record<string, string>,
  rejected: OAuthErrorCode = 'FLOW_FAILED',
  signal?: AbortSignal,
): Promise<TokenResponse> {
  const response = await postForm(url, params, signal);
  if (!response.ok) {
    const code = response.status === 400 || response.status === 401 ? rejected : 'FLOW_FAILED';
    throw new OAuthError(code, `${vendor} token request failed (${await describeResponse(response)})`);
  }
  return readJsonBody(response, TokenResponseSchema, `the ${vendor} token response`, 'is missing access_token');
}

export function parseTokens(body: unknown): TokenResponse | undefined {
  const result = TokenResponseSchema.safeParse(body);
  return result.success ? result.data : undefined;
}

export function positiveSeconds(value: unknown, fallback: number): number {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : fallback;
}

export function expiryFrom(expiresIn: unknown, now: number = Date.now()): number {
  const expiry = now + positiveSeconds(expiresIn, 3600) * 1000;
  return Number.isFinite(expiry) ? expiry : now + 3600 * 1000;
}

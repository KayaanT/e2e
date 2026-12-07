/**
 * The HTTP an OAuth flow is made of: form-encoded POSTs to a token endpoint
 * and the token response every vendor answers with. Timing values from the
 * wire are coerced defensively: a `NaN` expiry written to disk would poison
 * the credentials file.
 */

import { z } from 'zod';
import { USER_AGENT } from '@e2e-dev/core/lib/internal/client-identity';
import { OAuthError, describeResponse, readJsonBody, type OAuthErrorCode } from './errors.ts';

/**
 * A token response. Vendor-specific fields ride along; an optional token of the
 * wrong type is dropped, and `expires_in` stays raw for `expiryFrom`.
 */
const TokenResponseSchema = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().optional().catch(undefined),
  id_token: z.string().optional().catch(undefined),
  expires_in: z.unknown().optional(),
});

export type TokenResponse = z.infer<typeof TokenResponseSchema>;

/**
 * POSTs a body that carries a credential: a refresh token, a code and its
 * verifier, a device code. A redirect is refused, not followed: a 307 or 308
 * would send the body again to whatever host the answer names, and token
 * endpoints have no redirect semantics (RFC 6749).
 */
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

/** POSTs a grant as a form, the way RFC 6749 token endpoints take it. */
export function postForm(url: string, params: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  return postCredential(url, 'application/x-www-form-urlencoded', new URLSearchParams(params).toString(), signal);
}

/**
 * Posts a grant and returns the tokens. A 400 or 401 means the grant itself
 * was rejected and maps to `rejected` (LOGIN_REQUIRED for a refresh, FLOW_FAILED
 * for a code exchange); anything else not OK is FLOW_FAILED. The message names
 * the failure only; the fetch that called for the refresh appends the remedy.
 */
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

/** The tokens in a token endpoint's JSON body, or undefined when it carries no access token. */
export function parseTokens(body: unknown): TokenResponse | undefined {
  const result = TokenResponseSchema.safeParse(body);
  return result.success ? result.data : undefined;
}

/** A seconds value from the server, or the default when it is missing or not a positive finite number. */
export function positiveSeconds(value: unknown, fallback: number): number {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : fallback;
}

/** When a token expires, from `expires_in`; one hour when the server names nothing usable. */
export function expiryFrom(expiresIn: unknown, now: number = Date.now()): number {
  const expiry = now + positiveSeconds(expiresIn, 3600) * 1000;
  return Number.isFinite(expiry) ? expiry : now + 3600 * 1000;
}

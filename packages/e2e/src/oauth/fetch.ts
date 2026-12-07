/**
 * The fetch an AI SDK provider is constructed with. Per request it reads the
 * stored credentials, refreshes them ahead of expiry, replaces the SDK's key
 * header with the bearer token, and hands the request to the provider; on a
 * 401 it refreshes once and retries, or, with nothing to refresh, reports
 * that the user signs in again. One refresh serves every model instance,
 * every concurrent call, and every worker process over the same credentials
 * file, because vendors that rotate refresh tokens reject the second
 * concurrent refresh.
 */

import { registerProviderKey } from '@e2e-dev/core/lib/run/secrecy';
import { withAbort } from '@e2e-dev/core/lib/internal/time';
import { OAuthError, describeResponse } from './errors.ts';
import { sameLogin } from './store.ts';
import type { CredentialStore, FetchFunction, OAuthCredentials, OAuthProvider } from './types.ts';

export interface OAuthFetchOptions {
  readonly store: CredentialStore;
  /** The `User-Agent` sent to the vendor; name your product, never another client. */
  readonly userAgent: string;
  readonly fetch?: FetchFunction;
  /** How a missing or expired login is fixed; the CLI names its own command. */
  readonly loginHint?: string;
}

/** Refresh this long before `expires`, so a call never starts on a token about to lapse. */
const REFRESH_SKEW_MS = 120_000;
/** After a rejected refresh token, how long to wait for another process to store the rotated one. */
const ROTATION_WAIT_MS = 500;
const ROTATION_ATTEMPTS = 4;

/** Credentials renewed for this process that the source does not hold, and the stored login they stand in for. */
interface Renewed {
  readonly credentials: OAuthCredentials;
  readonly over: OAuthCredentials;
}

/**
 * Per credentials source: the refresh in flight, and credentials renewed for
 * this process when the source could not keep them (the environment store,
 * or a file write that failed after the vendor rotated the token). Stores
 * with the same `sharedKey` share one entry, so separate model instances
 * never race each other's refresh.
 */
interface SharedState {
  readonly refreshing: Map<string, Promise<OAuthCredentials>>;
  readonly renewed: Map<string, Renewed>;
}
const byObject = new WeakMap<CredentialStore, SharedState>();
const byKey = new Map<string, SharedState>();

function sharedState(store: CredentialStore): SharedState {
  const fresh = (): SharedState => ({ refreshing: new Map(), renewed: new Map() });
  if (store.sharedKey === undefined) {
    const state = byObject.get(store) ?? fresh();
    byObject.set(store, state);
    return state;
  }
  const state = byKey.get(store.sharedKey) ?? fresh();
  byKey.set(store.sharedKey, state);
  return state;
}

export function createOAuthFetch<Credentials extends OAuthCredentials>(
  provider: OAuthProvider<Credentials, never>,
  options: OAuthFetchOptions,
): FetchFunction {
  const upstream = options.fetch ?? globalThis.fetch;
  const { store } = options;
  const shared = sharedState(store);
  const remedy = options.loginHint ?? 'sign in again';

  async function current(): Promise<Credentials> {
    let before = shared.renewed.get(provider.id);
    let stored = await store.get(provider.id);
    let kept = shared.renewed.get(provider.id);
    // A login renewed while the store answered can't be weighed against that answer, which may be older or newer: read again.
    while (kept !== before) {
      before = kept;
      stored = await store.get(provider.id);
      kept = shared.renewed.get(provider.id);
    }
    // What this process renewed wins while the source still holds the login it stands in for; a login or logout meanwhile wins over it.
    if (kept !== undefined) {
      if (sameLogin(stored, kept.over)) return known(kept.credentials as Credentials);
      shared.renewed.delete(provider.id);
    }
    if (stored === undefined) {
      throw new OAuthError(
        'NOT_LOGGED_IN',
        `no ${provider.name} login is stored${options.loginHint === undefined ? '' : `; ${options.loginHint}`}`,
      );
    }
    // The store holds this provider's own shape.
    return known(stored as Credentials);
  }

  /** `credentials`, once the run redacts them like a provider key: before a token is sent anywhere, to the vendor's API or its token endpoint, an answer that quotes it back is covered. */
  function known(credentials: Credentials): Credentials {
    registerProviderKey(`${provider.id}.access-token`, credentials.access);
    registerProviderKey(`${provider.id}.refresh-token`, credentials.refresh);
    return credentials;
  }

  /**
   * Stores what `sent` was renewed to, unless a login or logout replaced the
   * stored login meanwhile. The vendor has already rotated `sent`, so when the
   * store cannot take `renewed`, this process keeps it rather than lose the
   * login; a failed write still fails the call, since every other process
   * reads the rotated token from the file.
   */
  async function persist(sent: Credentials, renewed: Credentials): Promise<void> {
    const kept = shared.renewed.get(provider.id);
    // When `sent` was itself kept in memory, the store still holds the login it stood in for.
    const stored = kept !== undefined && sameLogin(sent, kept.credentials) ? kept.over : sent;
    try {
      await store.replace(provider.id, stored, renewed);
      shared.renewed.delete(provider.id);
    } catch (cause) {
      shared.renewed.set(provider.id, { credentials: renewed, over: stored });
      if (cause instanceof OAuthError && cause.code === 'MISCONFIGURED') return;
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new OAuthError('FLOW_FAILED', `the renewed ${provider.name} login could not be saved (${reason}); this process keeps using it, other processes have to ${remedy}`, { cause });
    }
  }

  /** After a rejected refresh token: the credentials another process stored meanwhile, if any. */
  async function rotatedElsewhere(rejected: Credentials): Promise<Credentials | undefined> {
    for (let attempt = 0; attempt < ROTATION_ATTEMPTS; attempt += 1) {
      const latest = await current();
      if (latest.refresh !== rejected.refresh) return latest;
      await new Promise((resolve) => setTimeout(resolve, ROTATION_WAIT_MS));
    }
    return undefined;
  }

  function refresh(stale: Credentials): Promise<Credentials> {
    let pending = shared.refreshing.get(provider.id) as Promise<Credentials> | undefined;
    if (pending === undefined) {
      pending = (async () => {
        const outcome = await store.exclusive(provider.id, async () => {
          // Another process may have refreshed already: prefer what the store holds now.
          const latest = await current();
          if (latest.access !== stale.access && !expiring(latest)) return { renewed: latest };
          try {
            // No deadline: the vendor may rotate the token before a late answer,
            // and dropping that answer loses the login.
            const renewed = known(await provider.refresh(latest));
            await persist(latest, renewed);
            return { renewed };
          } catch (cause) {
            if (cause instanceof OAuthError && cause.code === 'LOGIN_REQUIRED') {
              return { rejected: cause, sent: latest };
            }
            throw cause;
          }
        });
        if ('renewed' in outcome) return outcome.renewed;
        // After the lock, so waiters on a revoked login do not wait out each other's poll.
        const rotated = await rotatedElsewhere(outcome.sent);
        if (rotated !== undefined) return rotated;
        const { rejected } = outcome;
        throw new OAuthError('LOGIN_REQUIRED', `${rejected.message}; ${remedy}`, { cause: rejected });
      })().finally(() => shared.refreshing.delete(provider.id));
      shared.refreshing.set(provider.id, pending);
    }
    return pending;
  }

  return async (input, init) => {
    // Captured once so the request can be sent again after a refresh; a body stream is read here.
    const base = new Request(input, init);
    return withAbort(async () => {
      const body = base.method === 'GET' || base.method === 'HEAD' ? undefined : await base.arrayBuffer();
      const attempt = (credentials: Credentials) => {
        base.signal.throwIfAborted();
        const headers = new Headers(base.headers);
        headers.delete('x-api-key');
        headers.set('authorization', `Bearer ${credentials.access}`);
        headers.set('user-agent', options.userAgent);
        const request = new Request(base.url, { method: base.method, headers, signal: base.signal, ...(body === undefined ? {} : { body }) });
        return provider.send === undefined ? upstream(request) : provider.send(request, credentials, upstream);
      };

      let credentials = await current();
      if (expiring(credentials)) credentials = await refresh(credentials);
      const response = await attempt(credentials);
      if (response.status !== 401) return response;
      // Nothing to refresh (Copilot's GitHub token) means the token is revoked for good.
      if (credentials.refresh === '') {
        throw new OAuthError('LOGIN_REQUIRED', `${provider.name} rejected the stored token (${await describeResponse(response)}); ${remedy}`);
      }
      await response.body?.cancel();
      return attempt(await refresh(credentials));
    }, base.signal, () => base.signal.reason);
  };
}

/** True when the token lapses within the skew; a token with no expiry never does. */
function expiring(credentials: OAuthCredentials): boolean {
  return credentials.expires !== 0 && credentials.expires - REFRESH_SKEW_MS <= Date.now();
}

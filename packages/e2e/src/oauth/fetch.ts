import { registerProviderKey } from '@e2e-dev/core/lib/run/secrecy';
import { withAbort } from '@e2e-dev/core/lib/internal/time';
import { OAuthError, describeResponse } from './errors.ts';
import { sameLogin } from './store.ts';
import type { CredentialStore, FetchFunction, OAuthCredentials, OAuthProvider } from './types.ts';

export interface OAuthFetchOptions {
  readonly store: CredentialStore;
  readonly userAgent: string;
  readonly fetch?: FetchFunction;
  readonly loginHint?: string;
}

const REFRESH_SKEW_MS = 120_000;
const ROTATION_WAIT_MS = 500;
const ROTATION_ATTEMPTS = 4;

interface Renewed {
  readonly credentials: OAuthCredentials;
  readonly over: OAuthCredentials;
}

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
    while (kept !== before) {
      before = kept;
      stored = await store.get(provider.id);
      kept = shared.renewed.get(provider.id);
    }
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
    return known(stored as Credentials);
  }

  function known(credentials: Credentials): Credentials {
    registerProviderKey(`${provider.id}.access-token`, credentials.access);
    registerProviderKey(`${provider.id}.refresh-token`, credentials.refresh);
    return credentials;
  }

  async function persist(sent: Credentials, renewed: Credentials): Promise<void> {
    const kept = shared.renewed.get(provider.id);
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
          const latest = await current();
          if (latest.access !== stale.access && !expiring(latest)) return { renewed: latest };
          try {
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
      if (credentials.refresh === '') {
        throw new OAuthError('LOGIN_REQUIRED', `${provider.name} rejected the stored token (${await describeResponse(response)}); ${remedy}`);
      }
      await response.body?.cancel();
      return attempt(await refresh(credentials));
    }, base.signal, () => base.signal.reason as Error);
  };
}

function expiring(credentials: OAuthCredentials): boolean {
  return credentials.expires !== 0 && credentials.expires - REFRESH_SKEW_MS <= Date.now();
}

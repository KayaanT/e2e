import { createOAuthFetch } from './fetch.ts';
import { USER_AGENT } from '@e2e-dev/core/lib/internal/client-identity';
import { credentialSource, getProvider, type ProviderId } from './providers.ts';
import type { CredentialStore, SubscriptionModel } from './types.ts';

export async function listModels(providerId: ProviderId, store?: CredentialStore): Promise<SubscriptionModel[]> {
  const provider = getProvider(providerId);
  const fetch = createOAuthFetch(provider, { ...credentialSource(providerId, store), userAgent: USER_AGENT });
  return provider.models(fetch);
}

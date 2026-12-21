import { realmSlot } from '@e2e-dev/core/lib/internal/realm-slot';
import type { ProviderId } from './providers.ts';

const loginSlot = realmSlot<ProviderId>('e2e.oauth.login.v1');

export function withLogin<T extends object>(model: T, provider: ProviderId): T {
  loginSlot.set(model, provider);
  return model;
}

export function loginOf(model: unknown): ProviderId | undefined {
  return loginSlot.get(model);
}

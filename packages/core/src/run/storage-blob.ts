import type { ResolvedTarget } from '../config/resolve.ts';
import type { RestoredState } from './engine-host.ts';
import { ConfigurationError } from '../internal/errors.ts';
import { realmSlot } from '../internal/realm-slot.ts';
import type { SecretLedger } from '../internal/redact.ts';
import type { SavedSecrets } from './secrecy.ts';
import { targetIdentity } from './sessions.ts';

interface StorageFacts {
  readonly secrets: SavedSecrets;
  readonly identity: string;
  readonly expiresAt: string | undefined;
}

const storageFactsSlot = realmSlot<WeakMap<Blob, StorageFacts>>('e2e.storageBlobs.v1');

function storageFactsMap(): WeakMap<Blob, StorageFacts> {
  let map = storageFactsSlot.get(globalThis);
  if (map === undefined) {
    map = new WeakMap();
    storageFactsSlot.set(globalThis, map);
  }
  return map;
}

function storageIdentity(target: ResolvedTarget): string {
  const { engineName, engineVersion, platform, appIdentity } = targetIdentity(target);
  return JSON.stringify([engineName, engineVersion, platform, appIdentity]);
}

export function rememberStorage(storage: Blob, ledger: SecretLedger, target: ResolvedTarget, expiresAt: string | undefined): void {
  storageFactsMap().set(storage, { secrets: ledger.entries(), identity: storageIdentity(target), expiresAt });
}

export function restorableStorage(api: string, storage: Blob, target: ResolvedTarget): SavedSecrets {
  const facts = storageFactsMap().get(storage);
  if (facts === undefined) return [];
  if (facts.identity !== storageIdentity(target)) {
    throw new ConfigurationError(
      'SESSION_MISMATCH',
      `${api} storage was read on another engine, engine version, or app than target "${target.name}" runs; restore it into a context of the same engine version and app`,
    );
  }
  if (facts.expiresAt !== undefined && Date.parse(facts.expiresAt) <= Date.now()) {
    throw new ConfigurationError('SESSION_EXPIRED', `${api} storage expired at ${facts.expiresAt}; read it again with context.storage.get()`);
  }
  return facts.secrets;
}

export function restoredStorage(api: string, storage: Blob, target: ResolvedTarget): RestoredState {
  return {
    state: { data: storage },
    secrets: restorableStorage(api, storage, target),
    check: () => void restorableStorage(api, storage, target),
  };
}

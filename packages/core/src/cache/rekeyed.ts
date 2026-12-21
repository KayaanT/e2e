import type { ResolvedCacheConfig } from '../config/resolve.ts';
import { FileCacheStore, MAX_CACHE_WIRE_BYTES } from './store.ts';
import type { TraceKeyContext, TraceProvenance } from './trace.ts';

export class StoredRecordings {
  private readonly store: FileCacheStore;
  private listing: Promise<ReadonlyMap<string, readonly string[]>> | undefined;

  constructor(store: FileCacheStore) {
    this.store = store;
  }

  async underAnotherKey(keyHash: string, step: TraceProvenance): Promise<{ readonly keyHash: string; readonly keyedBy?: TraceKeyContext } | 'unlisted' | undefined> {
    const key = stepKey(step);
    if (key === undefined) return undefined;
    let listing: ReadonlyMap<string, readonly string[]>;
    try {
      this.listing ??= this.list().catch((cause: unknown) => {
        this.listing = undefined;
        throw cause;
      });
      listing = await this.listing;
    } catch {
      return 'unlisted';
    }
    for (const candidate of listing.get(key) ?? []) {
      if (candidate === keyHash) continue;
      const read = await this.store.read(candidate).catch(() => undefined);
      if (read?.status === 'hit') {
        const keyedBy = read.entry.payload.keyedBy;
        return { keyHash: candidate, ...(keyedBy === undefined ? {} : { keyedBy }) };
      }
    }
    return undefined;
  }

  private async list(): Promise<ReadonlyMap<string, readonly string[]>> {
    const steps = new Map<string, string[]>();
    for (const keyHash of await this.store.keyHashes()) {
      const read = await this.store.read(keyHash);
      if (read.status !== 'hit' || read.entry.payload.truncated === true) continue;
      const key = read.entry.payload.recordedFor === undefined ? undefined : stepKey(read.entry.payload.recordedFor);
      if (key !== undefined) steps.set(key, [...(steps.get(key) ?? []), keyHash]);
    }
    return steps;
  }
}

export function storedRecordingsFor(cache: ResolvedCacheConfig): StoredRecordings | undefined {
  if (cache.strict === false || cache.mode === 'off' || cache.store !== undefined) return undefined;
  return new StoredRecordings(new FileCacheStore({ directory: cache.dir, maxBytes: MAX_CACHE_WIRE_BYTES, writable: false }));
}

function stepKey(step: TraceProvenance): string | undefined {
  const { testId, targetId, instructionDigest, paramsDigest, callIndex, agent, actor, identityDigest } = step;
  if (paramsDigest === undefined || callIndex === undefined || agent === undefined) return undefined;
  return JSON.stringify([testId, targetId, instructionDigest, paramsDigest, callIndex, agent, identityDigest ?? null, actor ?? null]);
}

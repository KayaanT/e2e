/**
 * The agent recordings of the contexts a test made with `context.create()`,
 * for one attempt: a replay cache per context, keyed by the context's key
 * beside what keys the test's own, so two contexts given the same
 * instruction record and replay apart. They settle with the test's own
 * recordings, by the test's record, where every context's steps stand in the
 * order they began: a check that passed on any context confirms what another
 * did before it.
 */

import { createAgentCacheContext, settleStagedTraces, type AgentCacheContext, type AttemptSettlement, type CacheWrite } from '@e2e-dev/core/lib/cache/context';

/** What keys the attempt's recordings: `createAgentCacheContext`'s options, but for the context's name. */
export type AttemptCacheIdentity = Omit<Parameters<typeof createAgentCacheContext>[0], 'actor'>;

interface HeldCache {
  readonly cache: AgentCacheContext;
  /** Where a step of the context's own record stands in the test's. */
  readonly placed: (stepIndex: number) => number | undefined;
}

export class ContextRecordings {
  private readonly held: HeldCache[] = [];

  /** `identity` is undefined for an attempt whose agent steps neither replay nor record. */
  constructor(private readonly identity: AttemptCacheIdentity | undefined) {}

  /**
   * The replay cache of a context the test just made, whose key is `key`
   * (`MadeContexts`): its name, told apart from a context that had the name
   * before it, which counted its own calls. Undefined when caching is off.
   */
  cache(key: string, placed: HeldCache['placed']): AgentCacheContext | undefined {
    if (this.identity === undefined) return undefined;
    const cache = createAgentCacheContext({ ...this.identity, actor: key });
    if (cache !== undefined) this.held.push({ cache, placed });
    return cache;
  }

  /**
   * Settles what every context's agent steps recorded, by how the attempt
   * ended. Returns what became of each recording, by its step's index in the
   * test's record. Call it once the contexts are closed; `settlement` is
   * undefined for an interrupted attempt.
   */
  async settle(settlement: AttemptSettlement | undefined): Promise<ReadonlyMap<number, CacheWrite>> {
    const writes = new Map<number, CacheWrite>();
    for (const { cache, placed } of this.held) {
      for (const [index, write] of await settleStagedTraces(cache, settlement, placed)) writes.set(index, write);
    }
    return writes;
  }
}

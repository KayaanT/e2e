import { InfrastructureError } from '@e2e-dev/core/lib/internal/errors';
import type { AppProcesses } from './managed-process.ts';

export interface ProcessPool {
  acquire(key: string, start: (signal: AbortSignal, exited: () => void) => Promise<AppProcesses>, signal: AbortSignal): Promise<AppProcesses>;
}

export const UNSHARED: ProcessPool = { acquire: (_key, start, signal) => start(signal, () => undefined) };

interface SharedEntry<Held extends AppProcesses> {
  users: number;
  startedWork: boolean;
  settled: boolean;
  waiting: number;
  readonly abandon: AbortController;
  readonly started: Promise<Held>;
}

export class SharedProcesses<Held extends AppProcesses = AppProcesses> implements ProcessPool {
  private readonly entries = new Map<string, SharedEntry<Held>>();
  private readonly draining = new Map<string, Promise<unknown>>();

  constructor(private readonly options: { readonly waitForAbandonedStart?: boolean } = {}) {}

  async acquire(key: string, start: (signal: AbortSignal, exited: () => void) => Promise<Held>, signal: AbortSignal): Promise<Held> {
    let entry = this.entries.get(key);
    if (entry === undefined) {
      const drained = (this.draining.get(key) ?? Promise.resolve()).catch(() => undefined);
      const abandon = new AbortController();
      const created: SharedEntry<Held> = {
        users: 0,
        startedWork: false,
        settled: false,
        waiting: 0,
        abandon,
        started: drained.then(async () => {
          if (abandon.signal.aborted) {
            throw new InfrastructureError('CANCELLED', 'gave up waiting on a shared process start');
          }
          created.startedWork = true;
          try {
            const held = await start(abandon.signal, () => this.exited(key, created));
            created.settled = true;
            return held;
          } catch (cause) {
            created.settled = true;
            this.forget(key, created);
            throw cause;
          }
        }),
      };
      created.started.catch(() => undefined);
      this.entries.set(key, created);
      entry = created;
    }
    const shared = entry;
    shared.users += 1;
    shared.waiting += 1;
    let abandoned: Promise<unknown> | undefined;
    const giveUp = (): void => {
      shared.waiting -= 1;
      if (shared.waiting > 0 || shared.settled) return;
      shared.abandon.abort();
      this.forget(key, shared);
      if (!shared.startedWork) return;
      abandoned = this.drain(key, shared.started.then(
        (started) => started.stop(() => undefined),
        () => undefined,
      ));
    };
    if (signal.aborted) giveUp();
    else signal.addEventListener('abort', giveUp, { once: true });

    let processes: Held;

    try {
      processes = await Promise.race([shared.started, cancelled(signal, shared.started)]);
      if (abandoned !== undefined || shared.abandon.signal.aborted) {
        throw new InfrastructureError('CANCELLED', 'gave up waiting on a shared process start');
      }
    } catch (cause) {
      if (abandoned !== undefined) {
        shared.users -= 1;
        if (this.options.waitForAbandonedStart) {
          await abandoned.catch(() => undefined);
        }
        throw cause;
      }
      const held = shared.settled && !shared.abandon.signal.aborted ? await shared.started.catch(() => undefined) : undefined;
      if (held === undefined) {
        shared.users -= 1;
        throw cause;
      }
      const released = this.release(key, shared, held, () => undefined).catch(() => undefined);
      if (this.options.waitForAbandonedStart) {
        await released;
      }
      throw cause;
    } finally {
      signal.removeEventListener('abort', giveUp);
      if (!signal.aborted) shared.waiting -= 1;
    }

    return { ...processes, stop: (onFailure) => this.release(key, shared, processes, onFailure) };
  }

  private async release(key: string, entry: SharedEntry<Held>, processes: Held, onFailure: Parameters<Held['stop']>[0]): Promise<void> {
    entry.users -= 1;

    if (entry.users > 0) {
      return;
    }

    this.forget(key, entry);

    const stopping = processes.stop(onFailure);
    void this.drain(key, stopping);
    await stopping;
  }

  private exited(key: string, entry: SharedEntry<Held>): void {
    if (this.entries.get(key) !== entry) return;
    this.forget(key, entry);
    void this.drain(key, entry.started.then((held) => held.stop(() => undefined), () => undefined));
  }

  private drain(key: string, work: Promise<unknown>): Promise<unknown> {
    const prior = this.draining.get(key);
    const tracked = prior === undefined ? work : Promise.allSettled([prior, work]);
    this.draining.set(key, tracked);
    const clear = (): void => {
      if (this.draining.get(key) === tracked) this.draining.delete(key);
    };
    tracked.then(clear, clear);
    return tracked;
  }

  async drained(): Promise<void> {
    const waited = new Set<Promise<unknown>>();

    for (;;) {
      const pending = [...this.draining.values()].filter((stopping) => !waited.has(stopping));

      if (pending.length === 0) {
        return;
      }

      await Promise.allSettled(pending);

      for (const stopping of pending) {
        waited.add(stopping);
      }
    }
  }

  private forget(key: string, entry: SharedEntry<Held>): void {
    if (this.entries.get(key) === entry) this.entries.delete(key);
  }
}

function cancelled(signal: AbortSignal, started: Promise<unknown>): Promise<never> {
  return new Promise((_resolve, reject) => {
    const abort = (): void => reject(new InfrastructureError('CANCELLED', 'gave up waiting on a shared process start'));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    const forget = (): void => signal.removeEventListener('abort', abort);
    started.then(forget, forget);
  });
}

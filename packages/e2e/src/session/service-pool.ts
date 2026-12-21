import { SharedProcesses } from '../run/process-pool.ts';
import type { RunServices } from '../run/services.ts';

export type PooledService = RunServices & { readonly order: number };

export class ServicePool {
  private readonly shared = new SharedProcesses<PooledService>({ waitForAbandonedStart: true });
  private started = 0;

  acquire(key: string, start: (signal: AbortSignal) => Promise<PooledService>, signal: AbortSignal): Promise<PooledService> {
    return this.shared.acquire(key, start, signal);
  }

  nextOrder(): number {
    this.started += 1;

    return this.started;
  }

  drained(): Promise<void> {
    return this.shared.drained();
  }
}

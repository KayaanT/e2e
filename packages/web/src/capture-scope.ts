import type { JSHandle } from 'playwright-core';
import { callAborted, EngineError, raceAbort, withTimeout } from '@e2e-dev/core/engine';

export class CaptureScope {
  private active = true;
  private readonly handles = new Set<JSHandle>();

  constructor(readonly deadline: number, private readonly signal: AbortSignal) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      this.check();
      const result = await withTimeout(
        raceAbort(work, this.signal, 'observe'),
        this.deadline - Date.now(),
        captureTimeout,
      );
      this.check();
      return result;
    } finally {
      this.active = false;
      for (const handle of this.handles) void handle.dispose().catch(() => undefined);
      this.handles.clear();
    }
  }

  async read<T>(work: () => Promise<T>, receive?: (value: T) => void): Promise<T> {
    this.check();
    const value = await work();
    receive?.(value);
    this.check();
    return value;
  }

  own(handle: JSHandle): boolean {
    if (this.active) this.handles.add(handle);
    else void handle.dispose().catch(() => undefined);
    return this.active;
  }

  release(handle: JSHandle): void {
    this.handles.delete(handle);
  }

  check(): void {
    if (this.signal.aborted) throw callAborted(this.signal, 'observe');
    if (!this.active || Date.now() >= this.deadline) throw captureTimeout();
  }
}

function captureTimeout(): EngineError {
  return new EngineError('OPERATION_TIMEOUT', 'observation capture timed out', { retryable: false });
}

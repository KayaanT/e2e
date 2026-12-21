import { asEngineError } from '../internal/errors.ts';
import { EngineError, type EngineCall } from './contract.ts';

export const MAX_UNSETTLED = 16;

interface Entry {
  readonly error: unknown;
  holder?: RunningStep | undefined;
}

interface RunningStep {
  readonly given: AbortSignal;
  readonly reported: AbortController;
  handed?: Entry;
}

function delivered(error: unknown): unknown {
  const engineError = asEngineError(error);
  if (engineError?.retryable !== true) return error;
  return new EngineError(engineError.code, engineError.message, { retryable: false, cause: error });
}

function mayHaveCommitted(cause: unknown): boolean {
  return asEngineError(cause)?.code === 'ACTION_MAY_HAVE_COMMITTED';
}

export class PendingErrors {
  private readonly queue: Entry[] = [];
  private readonly running = new Set<RunningStep>();

  report(error: unknown): void {
    const entry: Entry = { error };
    for (const step of this.running) {
      if (step.given.aborted) continue;
      this.running.delete(step);
      entry.holder = step;
      step.handed = entry;
      this.queue.push(entry);
      step.reported.abort(error);
      return;
    }
    if (this.queue.length < MAX_UNSETTLED) this.queue.push(entry);
  }

  throwFirst(): void {
    const index = this.queue.findIndex((entry) => entry.holder === undefined || entry.holder.given.aborted);
    if (index === -1) return;
    const [entry] = this.queue.splice(index, 1);
    throw delivered(entry?.error);
  }

  throwOver(cause: unknown, signal: AbortSignal): void {
    if (signal.aborted || mayHaveCommitted(cause)) return;
    this.throwFirst();
  }

  get waiting(): boolean {
    return this.queue.length > 0;
  }

  drain(): { readonly error: unknown } | undefined {
    const [entry] = this.queue.splice(0);
    return entry === undefined ? undefined : { error: entry.error };
  }

  async step<R>(call: EngineCall, run: (call: EngineCall) => Promise<R>, verifies: boolean): Promise<R> {
    this.throwFirst();
    if (!verifies) {
      try {
        return await run(call);
      } catch (cause) {
        this.throwOver(cause, call.signal);
        throw cause;
      }
    }
    const step: RunningStep = { given: call.signal, reported: new AbortController() };
    this.running.add(step);
    const abandon = (): void => {
      this.running.delete(step);
      if (step.handed !== undefined) step.handed.holder = undefined;
    };
    call.signal.addEventListener('abort', abandon, { once: true });
    let result: R;
    try {
      result = await run({ ...call, signal: AbortSignal.any([call.signal, step.reported.signal]) });
    } catch (cause) {
      if (!mayHaveCommitted(cause)) this.handOn(step);
      this.throwOver(cause, call.signal);
      throw cause;
    } finally {
      call.signal.removeEventListener('abort', abandon);
      abandon();
    }
    this.handOn(step);
    if (!call.signal.aborted) this.throwFirst();
    return result;
  }

  private handOn(step: RunningStep): void {
    const entry = step.handed;
    if (entry === undefined || step.given.aborted) return;
    const index = this.queue.indexOf(entry);
    if (index === -1) return;
    this.queue.splice(index, 1);
    throw delivered(entry.error);
  }
}

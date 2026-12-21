import { Deadline } from '../internal/time.ts';
import { leftRunning, readSignal } from './operation-scope.ts';

interface Phase {
  readonly signal: AbortSignal;
  readonly deadline: Deadline;
}

const ENDED: Phase = { signal: AbortSignal.abort(), deadline: new Deadline(0) };

export interface PhaseTimeout {
  timeOutIfDue(): boolean;
}

export class AttemptBudget {
  private current: Phase;
  private combined: { readonly reading: AbortSignal; readonly phase: AbortSignal; readonly signal: AbortSignal } | undefined;

  constructor(signal: AbortSignal, deadline: Deadline, private readonly parent?: AttemptBudget) {
    this.current = { signal, deadline };
  }

  get signal(): AbortSignal {
    const reading = this.parent?.signal ?? readSignal();
    const phase = this.phase.signal;
    if (reading === undefined) return phase;
    if (this.combined?.reading !== reading || this.combined.phase !== phase) {
      this.combined = { reading, phase, signal: AbortSignal.any([reading, phase]) };
    }
    return this.combined.signal;
  }

  get deadline(): Deadline {
    return this.parent?.deadline ?? this.phase.deadline;
  }

  get clock(): Deadline {
    return this.current.deadline;
  }

  set clock(deadline: Deadline) {
    this.current = { signal: this.current.signal, deadline };
  }

  private get phase(): Phase {
    return leftRunning() ? ENDED : this.current;
  }

  enter(parent: AbortSignal, timeoutMs: number): AbortController {
    const controller = new AbortController();
    this.current = {
      signal: AbortSignal.any([parent, controller.signal]),
      deadline: new Deadline(timeoutMs),
    };
    return controller;
  }

  end(): void {
    this.current = ENDED;
  }

  async capped<T>(timeoutMs: number, body: () => Promise<T>, cancel?: AbortSignal): Promise<T> {
    const phase = this.current;
    const capped = {
      signal: cancel === undefined ? phase.signal : AbortSignal.any([phase.signal, cancel]),
      deadline: Deadline.min(phase.deadline, new Deadline(timeoutMs)),
    };
    this.current = capped;
    try {
      return await body();
    } finally {
      if (this.current === capped) this.current = phase;
    }
  }
}

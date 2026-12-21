import { bound } from '../internal/text.ts';
import { timestamp } from '../internal/ids.ts';
import { MAX_EVENT_DETAIL_CHARS, type StepEvent } from '../run/step-event.ts';

const MAX_VALUE_CHARS = 80;
const MAX_RUNS = 4;

interface Run {
  readonly value: string;
  count: number;
  readonly atMs: number;
}

export class SampleHistory {
  constructor(
    private readonly name: string,
    private readonly redact: (text: string) => string,
  ) {}

  private readonly startedAt = timestamp();
  private readonly startedMs = Date.now();
  private readonly runs: Run[] = [];
  private reads = 0;

  add(value: string): void {
    this.reads += 1;
    const redacted = this.redact(value);
    const last = this.runs.at(-1);
    if (last?.value === redacted) last.count += 1;
    else this.runs.push({ value: redacted, count: 1, atMs: Date.now() - this.startedMs });
  }

  event(status: StepEvent['status']): StepEvent {
    const told = this.runs.length > 1 || status !== 'passed';
    return {
      kind: 'poll',
      name: this.name,
      startedAt: this.startedAt,
      durationMs: Date.now() - this.startedMs,
      status,
      count: this.reads,
      ...(told && this.runs.length > 0 ? { detail: this.detail() } : {}),
    };
  }

  private detail(): string {
    const shown = this.runs.length <= MAX_RUNS ? this.runs : [this.runs[0]!, ...this.runs.slice(-(MAX_RUNS - 1))];
    const parts = shown.map((run, index) => {
      const skipped = index === 1 && shown.length < this.runs.length ? '… -> ' : '';
      const at = index === 0 ? '' : `at ${run.atMs}ms `;
      return `${skipped}${at}${bound(run.value, MAX_VALUE_CHARS)}${run.count > 1 ? ` x${run.count}` : ''}`;
    });
    const text = parts.join(' -> ');
    return bound(text, MAX_EVENT_DETAIL_CHARS);
  }

  async record<T>(engine: { readonly signal: AbortSignal; recordEvent(event: StepEvent): void }, poll: () => Promise<T>): Promise<T> {
    let status: StepEvent['status'] = 'failed';
    try {
      const result = await poll();
      status = 'passed';
      return result;
    } finally {
      engine.recordEvent(this.event(status === 'failed' && engine.signal.aborted ? 'cancelled' : status));
    }
  }
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRunEventEmitter, type RunEvent } from '../../src/run/events.ts';

function fact(total: number): { type: 'collected'; total: number; files: []; repeatEach: 1; tests: [] } {
  return { type: 'collected', total, files: [], repeatEach: 1, tests: [] };
}

function collecting(events: RunEvent[]): { name: string; onEvent: (event: RunEvent) => void } {
  return {
    name: 'collecting',
    onEvent: (event) => {
      events.push(event);
    },
  };
}

const warn = (line: string): void => void process.stderr.write(line);

describe('createRunEventEmitter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('delivers an event a sink emits while it is handed one after that one, in seq order, to every sink', () => {
    const seen: Record<'first' | 'second', string[]> = { first: [], second: [] };
    const emit = createRunEventEmitter([
      {
        name: 'first',
        onEvent: (event) => {
          seen.first.push(`${event.seq}`);
          if (event.seq === 1) emit(fact(2));
        },
      },
      { name: 'second', onEvent: (event) => void seen.second.push(`${event.seq}`) },
    ], warn);
    emit(fact(1));
    expect(seen).toEqual({ first: ['1', '2'], second: ['1', '2'] });
  });

  it('quarantines a throwing sink without silencing the healthy one, and says so once on stderr', () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    let broken = 0;
    const events: RunEvent[] = [];
    const emit = createRunEventEmitter([
      {
        name: 'broken',
        onEvent: () => {
          broken += 1;
          throw new Error('broken host sink');
        },
      },
      collecting(events),
    ], warn);
    expect(() => emit(fact(1))).not.toThrow();
    emit(fact(2));
    emit(fact(3));
    expect(broken).toBe(1);
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(stderr.mock.calls.map((call) => String(call[0]))).toEqual([
      'e2e: reporter "broken" threw on collected: broken host sink; ignoring it for the rest of the run\n',
    ]);
  });

  it('quarantines an async sink whose promise rejects, without an unhandled rejection', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    let calls = 0;
    const events: RunEvent[] = [];
    const emit = createRunEventEmitter([
      {
        name: 'async',
        onEvent: async () => {
          calls += 1;
          throw new Error('async broken sink');
        },
      },
      collecting(events),
    ], warn);
    emit(fact(1));
    await new Promise((resolve) => setImmediate(resolve));
    emit(fact(2));
    emit(fact(3));
    expect(calls).toBe(1);
    expect(events).toHaveLength(3);
    expect(stderr.mock.calls.map((call) => String(call[0]))).toEqual([
      'e2e: reporter "async" threw on collected: async broken sink; ignoring it for the rest of the run\n',
    ]);
  });

  it('names a sink once when several of its pending promises reject', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const events: RunEvent[] = [];
    const emit = createRunEventEmitter([
      {
        name: 'slow',
        onEvent: () => new Promise((_resolve, reject) => setImmediate(() => reject(new Error('late'))))
      },
      collecting(events),
    ], warn);
    emit(fact(1));
    emit(fact(2));
    await new Promise((resolve) => setImmediate(resolve));
    emit(fact(3));
    expect(events).toHaveLength(3);
    expect(stderr.mock.calls.map((call) => String(call[0]))).toEqual([
      'e2e: reporter "slow" threw on collected: late; ignoring it for the rest of the run\n',
    ]);
  });
});

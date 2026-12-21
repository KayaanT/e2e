import { median } from '../bench-ab/stats.ts';

export type Tool = 'cachegrind' | 'time';

export interface Measurement {
  readonly iterations: number;
  readonly total: number;
}

export interface TrialSpread {
  readonly median: number;
  readonly min: number;
  readonly max: number;
  readonly spreadPercent: number;
}

export type Direction = 'lower' | 'higher' | 'same' | 'inconclusive';

export interface Assessment {
  readonly changePercent: number;
  readonly verdict: Direction;
  readonly reason: string;
  readonly separated: boolean;
}

export function cachegrindTotal(text: string): number {
  const line = /^summary:\s+(\d+)/m.exec(text);
  if (line?.[1] === undefined) throw new Error('no summary line in the Cachegrind output');
  const total = Number(line[1]);
  if (!Number.isSafeInteger(total) || total <= 0) throw new Error(`bad Cachegrind total: ${line[1]}`);
  return total;
}

export function slope(low: Measurement, high: Measurement): number {
  if (high.iterations <= low.iterations) throw new Error('the high run must have more iterations than the low run');
  const value = (high.total - low.total) / (high.iterations - low.iterations);
  if (!(value > 0)) throw new Error(`non-positive slope (${low.total} at ${low.iterations}, ${high.total} at ${high.iterations})`);
  return value;
}

export function spreadOf(values: readonly number[]): TrialSpread {
  if (values.length === 0) throw new Error('no trials');
  const mid = median(values);
  const min = Math.min(...values);
  const max = Math.max(...values);
  return { median: mid, min, max, spreadPercent: ((max - min) / mid) * 100 };
}

export function assess(tool: Tool, base: readonly number[], head: readonly number[], thresholdPercent: number): Assessment {
  if (base.length === 0 || base.length !== head.length) throw new Error('base and head need the same number of trials');
  let changePercent: number;
  let separated: boolean;
  let how: string;
  if (tool === 'cachegrind') {
    const b = spreadOf(base);
    const h = spreadOf(head);
    changePercent = (h.median / b.median - 1) * 100;
    separated = b.max < h.min || h.max < b.min;
    how = separated ? 'ranges do not overlap' : 'ranges overlap';
  } else {
    const paired = base.map((value, round) => ((head[round] as number) / value - 1) * 100);
    changePercent = median(paired);
    separated = paired.every((value) => value < 0) || paired.every((value) => value > 0);
    how = separated ? 'every round agrees' : 'rounds disagree';
  }
  if (Math.abs(changePercent) < thresholdPercent) {
    return { changePercent, verdict: 'same', reason: `${how}, change under ${thresholdPercent}%`, separated };
  }
  if (!separated) return { changePercent, verdict: 'inconclusive', reason: how, separated };
  return { changePercent, verdict: changePercent < 0 ? 'lower' : 'higher', reason: how, separated };
}

export function format(percent: number): string {
  const rounded = Math.round(percent * 1000) / 1000;
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

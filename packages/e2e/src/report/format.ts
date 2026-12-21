import { stripVTControlCharacters } from 'node:util';
import picocolors from 'picocolors';
import type { CacheWrite } from '@e2e-dev/core/lib/cache/context';
import { recordedText, sanitizeText, truncateUtf8 } from '@e2e-dev/core/lib/internal/errors';
import { redactError } from '@e2e-dev/core/lib/run/secrecy';
import type { ResultStatus } from '../run/records.ts';
import type { StepModelInfo, StepRecord } from '@e2e-dev/core/lib/run/steps';

export type Colors = ReturnType<typeof picocolors.createColors>;

export const F_POINTER = '❯';
export const F_CHECK = '✓';
export const F_CROSS = '×';

export function withActor(actor: string | undefined, call: string): string {
  return actor === undefined ? call : `${actor} › ${call}`;
}

const MAX_FIELD_BYTES = 8192;
const LONG_DASH = '⎯';
const TITLE_WIDTH = 11;

export function bounded(text: string): string {
  return truncateUtf8(sanitizeText(text), MAX_FIELD_BYTES).replaceAll('\t', ' ');
}

export function failureLine(error: { readonly code: string; readonly message: string }): string {
  return `${bounded(error.code)}: ${bounded(recordedText(error.message, redactError))}\n`;
}

export function ellipsize(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, Math.max(0, max - 1)).join('')}…`;
}

export function terminalColumns(): number {
  return process.stdout.columns || process.stderr.columns || 80;
}

export function terminalRows(): number {
  return process.stdout.rows || process.stderr.rows || 40;
}

export function formatTime(ms: number): string {
  const rounded = Math.round(ms);
  if (rounded < 1_000) return `${rounded}ms`;
  return `${(ms / 1_000).toFixed(2)}s`;
}

export function formatMinutes(ms: number): string {
  const total = Math.round(ms / 1_000);
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

export function durationText(pc: Colors, elapsedMs: number, startupMs: number): string {
  const aside: string[] = [];
  if (elapsedMs >= 60_000) aside.push(formatMinutes(elapsedMs));
  if (startupMs > 0) aside.push(`startup ${formatTime(startupMs)}`);
  const time = formatTime(elapsedMs);
  return aside.length === 0 ? time : `${time} ${pc.dim(`(${aside.join(', ')})`)}`;
}

export function formatClock(date: Date): string {
  return date.toTimeString().split(' ')[0] ?? '';
}

export function formatTokens(count: number): string {
  if (count < 1_000) return `${count}`;
  const hundreds = Math.round(count / 100);
  if (hundreds < 10_000) return `${(hundreds / 10).toFixed(1)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

export function formatCost(costUsd: number): string {
  return `$${costUsd.toFixed(costUsd < 0.1 ? 4 : 2)}`;
}

export function padTitle(pc: Colors, title: string): string {
  return pc.dim(`${title.padStart(TITLE_WIDTH)}  `);
}

export function rule(text: string, align: 'center' | 'right'): { before: string; after: string } {
  const columns = terminalColumns();
  const width = visibleWidth(text);
  const after = align === 'center' ? Math.max(0, Math.ceil((columns - width) / 2)) : 1;
  const before = Math.max(0, columns - width - after);
  return { before: LONG_DASH.repeat(before), after: LONG_DASH.repeat(after) };
}

export interface Counters {
  passed: number;
  failed: number;
  interrupted: number;
  flaky: number;
  skipped: number;
  total: number;
}

export function emptyCounters(): Counters {
  return { passed: 0, failed: 0, interrupted: 0, flaky: 0, skipped: 0, total: 0 };
}

export function statusBucket(status: ResultStatus): 'passed' | 'failed' | 'interrupted' | 'flaky' | 'skipped' {
  return status === 'timed-out' ? 'failed' : status;
}

export const STATUS_WORD: Record<ResultStatus, string> = {
  passed: 'passed',
  flaky: 'flaky',
  failed: 'failed',
  'timed-out': 'timed out',
  interrupted: 'interrupted',
  skipped: 'skipped',
};

export function tally(items: readonly { readonly status: ResultStatus }[]): Counters {
  const counters = emptyCounters();
  for (const item of items) {
    counters[statusBucket(item.status)] += 1;
    counters.total += 1;
  }
  return counters;
}

export function fileOutcome(counters: Counters): 'passed' | 'failed' | 'interrupted' | 'skipped' {
  if (counters.failed > 0) return 'failed';
  if (counters.interrupted > 0) return 'interrupted';
  if (counters.total > 0 && counters.skipped === counters.total) return 'skipped';
  return 'passed';
}

export function stateString(pc: Colors, counters: Counters): string {
  const parts = [
    counters.failed > 0 ? pc.bold(pc.red(`${counters.failed} failed`)) : undefined,
    counters.interrupted > 0 ? pc.bold(pc.yellow(`${counters.interrupted} interrupted`)) : undefined,
    pc.bold(pc.green(`${counters.passed} passed`)),
    counters.flaky > 0 ? pc.yellow(`${counters.flaky} flaky`) : undefined,
    counters.skipped > 0 ? pc.gray(`${counters.skipped} skipped`) : undefined,
  ].filter((part) => part !== undefined);
  return `${parts.join(pc.dim(' | '))}${pc.gray(` (${counters.total})`)}`;
}

export interface AiUsage {
  calls: number;
  tokens: number;
  inputTokens: number;
  cachedTokens: number;
  costUsd: number | undefined;
}

export function emptyUsage(): AiUsage {
  return { calls: 0, tokens: 0, inputTokens: 0, cachedTokens: 0, costUsd: undefined };
}

export function addUsage(into: AiUsage, usage: AiUsage): void {
  into.calls += usage.calls;
  into.tokens += usage.tokens;
  into.inputTokens += usage.inputTokens;
  into.cachedTokens += usage.cachedTokens;
  if (usage.costUsd !== undefined) into.costUsd = (into.costUsd ?? 0) + usage.costUsd;
}

function addStepsUsage(usage: AiUsage, steps: readonly StepRecord[]): void {
  for (const step of steps) {
    if (step.model === undefined) continue;
    usage.calls += step.model.calls;
    usage.tokens += step.model.inputTokens + step.model.outputTokens;
    usage.inputTokens += step.model.inputTokens;
    usage.cachedTokens += step.model.cacheReadTokens ?? 0;
    if (step.model.estimatedCostUsd !== undefined) {
      usage.costUsd = (usage.costUsd ?? 0) + step.model.estimatedCostUsd;
    }
  }
}

export function stepsUsage(stepLists: readonly (readonly StepRecord[])[]): AiUsage {
  const usage = emptyUsage();
  for (const steps of stepLists) addStepsUsage(usage, steps);
  return usage;
}

export function sumUsage(items: readonly { readonly usage: AiUsage }[]): AiUsage {
  const total = emptyUsage();
  for (const item of items) addUsage(total, item.usage);
  return total;
}

export function usageText(usage: AiUsage): string | undefined {
  if (usage.calls === 0) return undefined;
  const cached =
    usage.cachedTokens > 0 && usage.inputTokens > 0
      ? ` · ${String(Math.round((usage.cachedTokens / usage.inputTokens) * 100))}% cached`
      : '';
  const cost = usage.costUsd === undefined ? '' : ` · ${formatCost(usage.costUsd)}`;
  return `${formatTokens(usage.tokens)} tokens${cached}${cost}`;
}

export interface CacheTally {
  replayed: number;
  handedOff: number;
  missed: number;
  notSaved: number;
}

const NOT_SAVED: ReadonlySet<CacheWrite> = new Set(['unconfirmed', 'no-change', 'not-written']);

export function notSavedCount(steps: readonly StepRecord[]): number {
  return steps.filter((step) => step.cache?.write !== undefined && NOT_SAVED.has(step.cache.write)).length;
}

export function emptyCacheTally(): CacheTally {
  return { replayed: 0, handedOff: 0, missed: 0, notSaved: 0 };
}

export function addCacheTally(into: CacheTally, counts: CacheTally): void {
  into.replayed += counts.replayed;
  into.handedOff += counts.handedOff;
  into.missed += counts.missed;
  into.notSaved += counts.notSaved;
}

export function stepsCacheTally(stepLists: readonly (readonly StepRecord[])[]): CacheTally {
  const counts = emptyCacheTally();
  for (const steps of stepLists) {
    for (const step of steps) {
      switch (step.cache?.mode) {
        case 'self-finalized':
          counts.replayed += 1;
          break;
        case 'agent-concluded':
          counts.handedOff += 1;
          break;
        case 'missed':
          counts.missed += 1;
          break;
        case undefined:
          break;
      }
    }
  }
  return counts;
}

export function cacheText(pc: Colors, counts: CacheTally): string | undefined {
  const parts = [
    counts.replayed > 0 ? pc.green(`${counts.replayed} replayed`) : undefined,
    counts.handedOff > 0 ? pc.yellow(`${counts.handedOff} handed off`) : undefined,
    counts.missed > 0 ? `${counts.missed} missed` : undefined,
    counts.notSaved > 0 ? pc.yellow(`${counts.notSaved} not saved`) : undefined,
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(pc.dim(' · '));
}

export function stepModelLabel(model: Pick<StepModelInfo, 'provider' | 'model'>): string | undefined {
  const { provider, model: id } = model as Partial<Pick<StepModelInfo, 'provider' | 'model'>>;
  if (typeof provider !== 'string' || provider === '' || typeof id !== 'string' || id === '') return undefined;
  return `${provider}/${id}`;
}

export type ModelTally = Map<string, number>;

export function addModelTally(into: ModelTally, counts: ModelTally): void {
  for (const [label, calls] of counts) into.set(label, (into.get(label) ?? 0) + calls);
}

export function stepsModelTally(stepLists: readonly (readonly StepRecord[])[]): ModelTally {
  const counts: ModelTally = new Map();
  for (const steps of stepLists) {
    for (const step of steps) {
      if (step.model === undefined) continue;
      const label = stepModelLabel(step.model);
      if (label === undefined) continue;
      counts.set(label, (counts.get(label) ?? 0) + step.model.calls);
    }
  }
  return counts;
}

export function modelsText(counts: ModelTally): string | undefined {
  const [first, ...rest] = [...counts].toSorted(([labelA, callsA], [labelB, callsB]) => callsB - callsA || labelA.localeCompare(labelB));
  if (first === undefined) return undefined;
  if (rest.length === 0) return bounded(first[0]);
  return [first, ...rest].map(([label, calls]) => `${bounded(label)} (${calls} call${calls === 1 ? '' : 's'})`).join(' · ');
}

export function aiSegment(usage: AiUsage): string | undefined {
  const text = usageText(usage);
  return text === undefined ? undefined : `ai ${text}`;
}

const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x231a, 0x231b],
  [0x2329, 0x232a],
  [0x23e9, 0x23ec],
  [0x23f0, 0x23f0],
  [0x23f3, 0x23f3],
  [0x25fd, 0x25fe],
  [0x2614, 0x2615],
  [0x2648, 0x2653],
  [0x267f, 0x267f],
  [0x2693, 0x2693],
  [0x26a1, 0x26a1],
  [0x26aa, 0x26ab],
  [0x26bd, 0x26be],
  [0x26c4, 0x26c5],
  [0x26ce, 0x26ce],
  [0x26d4, 0x26d4],
  [0x26ea, 0x26ea],
  [0x26f2, 0x26f3],
  [0x26f5, 0x26f5],
  [0x26fa, 0x26fa],
  [0x26fd, 0x26fd],
  [0x2705, 0x2705],
  [0x270a, 0x270b],
  [0x2728, 0x2728],
  [0x274c, 0x274c],
  [0x274e, 0x274e],
  [0x2753, 0x2755],
  [0x2757, 0x2757],
  [0x2795, 0x2797],
  [0x27b0, 0x27b0],
  [0x27bf, 0x27bf],
  [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50],
  [0x2b55, 0x2b55],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x16fe0, 0x16fe4],
  [0x17000, 0x18cff],
  [0x1b000, 0x1b2ff],
  [0x1f004, 0x1f004],
  [0x1f0cf, 0x1f0cf],
  [0x1f18e, 0x1f18e],
  [0x1f191, 0x1f19a],
  [0x1f200, 0x1f251],
  [0x1f300, 0x1f64f],
  [0x1f680, 0x1f6ff],
  [0x1f7e0, 0x1f7eb],
  [0x1f7f0, 0x1f7f0],
  [0x1f90c, 0x1f9ff],
  [0x1fa70, 0x1faff],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];

const ZERO_WIDTH_PATTERN = /^[\p{M}\p{Cf}]$/u;
const ZERO_WIDTH_JOINER = 0x200d;
const VARIATION_SELECTOR_TEXT = 0xfe0e;
const VARIATION_SELECTOR_EMOJI = 0xfe0f;
const COMBINING_KEYCAP = 0x20e3;
let segmenter: Intl.Segmenter | undefined;

function codePointColumns(codePoint: number): number {
  if (codePoint < 0x300) return 1;
  const isHangulJamo = codePoint >= 0x1160 && codePoint <= 0x11ff;
  const isSkinTone = codePoint >= 0x1f3fb && codePoint <= 0x1f3ff;
  if (ZERO_WIDTH_PATTERN.test(String.fromCodePoint(codePoint)) || isHangulJamo || isSkinTone) {
    return 0;
  }
  return WIDE_RANGES.some(([start, end]) => codePoint >= start && codePoint <= end) ? 2 : 1;
}

function isRegionalIndicator(codePoint: number): boolean {
  return codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff;
}

function graphemeColumns(cluster: string): number {
  const codePoints = [...cluster].map((char) => char.codePointAt(0) ?? 0);
  if (codePoints.includes(VARIATION_SELECTOR_TEXT)) return 1;
  if (codePoints.some((codePoint) => codePoint === ZERO_WIDTH_JOINER || codePoint === VARIATION_SELECTOR_EMOJI || codePoint === COMBINING_KEYCAP)) return 2;
  if (codePoints.length === 2 && codePoints.every(isRegionalIndicator)) return 2;
  return codePoints.reduce((columns, codePoint) => columns + codePointColumns(codePoint), 0);
}

export function graphemes(text: string): { readonly text: string; readonly columns: number }[] {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });

  return Array.from(segmenter.segment(text), ({ segment }) => ({ text: segment, columns: graphemeColumns(segment) }));
}

export function visibleWidth(text: string): number {
  return graphemes(stripVTControlCharacters(text)).reduce((width, cluster) => width + cluster.columns, 0);
}

export function fitColumns(text: string, columns: number): string {
  const clusters = graphemes(text);
  if (clusters.reduce((width, cluster) => width + cluster.columns, 0) <= columns) return text;
  const limit = Math.max(0, columns - 1);
  let width = 0;
  let out = '';
  for (const cluster of clusters) {
    if (width + cluster.columns > limit) break;
    out += cluster.text;
    width += cluster.columns;
  }
  return `${out}…`;
}

export function repeatSuffix(repeat: number | undefined): string {
  return repeat === undefined || repeat === 0 ? '' : ` (repeat #${repeat})`;
}

export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

export function filterDecision(candidates: number, excluded: number): string {
  const tests = `${candidates} test${candidates === 1 ? '' : 's'}`;
  if (excluded === 0) return `kept all ${tests}`;
  if (excluded === candidates) return `left out all ${tests}`;
  return `kept ${candidates - excluded} of ${tests}, left out ${excluded}`;
}

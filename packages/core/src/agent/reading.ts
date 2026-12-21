import type { SemanticNode } from '../engine/surface.ts';
import { maskClocks, type SemanticAgentObservation } from './observation.ts';

export function normalizeReading(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, ' ').trim();
}

const READING_SLACK = 24;

const WORD_CHAR = /[\p{L}\p{N}]/u;

function reads(reading: string, needle: string): boolean {
  if (reading === needle) return true;
  for (let at = reading.indexOf(needle); at !== -1; at = reading.indexOf(needle, at + 1)) {
    const before = at === 0 ? '' : reading.charAt(at - 1);
    const after = reading.charAt(at + needle.length);
    if (!WORD_CHAR.test(before) && !WORD_CHAR.test(after)) return true;
  }
  return false;
}

function* descendants(node: SemanticNode): Generator<SemanticNode> {
  for (const child of node.children ?? []) {
    yield child;
    yield* descendants(child);
  }
}

export function nodeReading(
  observation: Pick<SemanticAgentObservation, 'nodes'>,
  needle: string,
  scope?: SemanticNode,
): SemanticNode | undefined {
  const longest = Math.max(needle.length * 3, needle.length + READING_SLACK);
  let best: { node: SemanticNode; length: number } | undefined;
  for (const node of scope === undefined ? observation.nodes.values() : descendants(scope)) {
    if (node.states?.hidden === true) continue;
    for (const label of [node.name, node.text]) {
      if (label === undefined) continue;
      const reading = normalizeReading(label);
      if (reading.length > longest || !reads(reading, needle)) continue;
      if (best === undefined || reading.length < best.length) best = { node, length: reading.length };
    }
  }
  return best?.node;
}

interface PageLine {
  readonly masked: string;
  readonly exact: string;
}

export interface PageReading {
  readonly lines: readonly PageLine[];
}

export function readPage(observation: Pick<SemanticAgentObservation, 'nodes'>): PageReading {
  const lines: PageLine[] = [];
  for (const node of observation.nodes.values()) {
    if (node.name === undefined && node.text === undefined) continue;
    const at = node.rect === undefined ? '' : `${String(Math.round(node.rect.x))},${String(Math.round(node.rect.y))}`;
    const exact = `${node.name ?? ''}|${node.text ?? ''}@${at}`;
    lines.push({ masked: maskClocks(exact), exact });
  }
  return { lines };
}

function sameLines(before: PageReading, after: PageReading): boolean {
  return before.lines.length === after.lines.length && before.lines.every((line, at) => line.masked === after.lines[at]?.masked);
}

const TURNOVER_CLOCKS = 2;

export function pageMoved(before: PageReading, after: PageReading): boolean {
  if (!sameLines(before, after)) return true;
  let ticked = 0;
  for (const [at, line] of before.lines.entries()) if (line.exact !== after.lines[at]?.exact) ticked += 1;
  return ticked >= TURNOVER_CLOCKS || (ticked > 0 && before.lines.length < 2);
}

const LANDED_NEW_SHARE = 1 / 3;

const LANDED_MIN_NEW_LINES = 2;

function newLines(before: PageReading, after: PageReading): number {
  const unmatched = new Map<string, number>();
  for (const line of before.lines) unmatched.set(line.masked, (unmatched.get(line.masked) ?? 0) + 1);
  let fresh = 0;
  for (const line of after.lines) {
    const left = unmatched.get(line.masked) ?? 0;
    if (left > 0) unmatched.set(line.masked, left - 1);
    else fresh += 1;
  }
  return fresh;
}

export function pageLanded(before: PageReading, after: PageReading): boolean {
  if (after.lines.length < before.lines.length || sameLines(before, after)) return false;
  return newLines(before, after) >= Math.max(LANDED_MIN_NEW_LINES, Math.ceil(after.lines.length * LANDED_NEW_SHARE));
}

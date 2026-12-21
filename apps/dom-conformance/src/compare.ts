import { labelOf, type Entry, type Json, type Semantics } from './normalize.ts';

export interface Difference {
  readonly scope: 'raw' | 'tree';
  readonly field: string;
  readonly node: string;
  readonly under: string;
  readonly reference: string;
  readonly other: string;
}

function fieldsOf(node: Entry): Map<string, string> {
  const fields = new Map<string, string>();
  const open = (value: Json | undefined, path: string): void => {
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const [key, inner] of Object.entries(value)) open(inner, `${path}.${key}`);
    } else if (value !== undefined) fields.set(path, JSON.stringify(value));
  };
  for (const [key, value] of Object.entries(node)) open(value, key);
  return fields;
}

interface Placed {
  readonly entry: Entry;
  readonly label: string;
  readonly depth: number;
  readonly parent: string;
}

function depthOf(entry: Entry, placed: readonly Placed[]): number {
  if (typeof entry['depth'] === 'number') return entry['depth'];
  if (entry['parent'] === -1) return 0;
  return (placed[entry['parent'] as number]?.depth ?? 0) + 1;
}

function place(nodes: readonly Entry[]): Placed[] {
  const placed: Placed[] = [];
  const open: Placed[] = [];
  for (const entry of nodes) {
    const depth = depthOf(entry, placed);
    const node = { entry, label: labelOf(entry), depth, parent: open[depth - 1]?.label ?? 'none' };
    open.length = depth;
    open[depth] = node;
    placed.push(node);
  }
  return placed;
}

function align(reference: readonly Placed[], other: readonly Placed[]): { pairs: [Placed, Placed][]; onlyReference: Placed[]; onlyOther: Placed[] } {
  const same = (a: Placed, b: Placed): boolean => a.depth === b.depth && a.label === b.label;
  const lengths: number[][] = Array.from({ length: reference.length + 1 }, () => Array.from<number>({ length: other.length + 1 }).fill(0));
  for (let i = reference.length - 1; i >= 0; i -= 1) {
    for (let j = other.length - 1; j >= 0; j -= 1) {
      lengths[i]![j] = same(reference[i]!, other[j]!) ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
    }
  }
  const pairs: [Placed, Placed][] = [];
  const onlyReference: Placed[] = [];
  const onlyOther: Placed[] = [];
  let i = 0;
  let j = 0;
  while (i < reference.length && j < other.length) {
    if (same(reference[i]!, other[j]!)) pairs.push([reference[i++]!, other[j++]!]);
    else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) onlyReference.push(reference[i++]!);
    else onlyOther.push(other[j++]!);
  }
  onlyReference.push(...reference.slice(i));
  onlyOther.push(...other.slice(j));
  return { pairs, onlyReference, onlyOther };
}

function shown(value: string | undefined, against: string | undefined): string {
  if (value === undefined) return 'absent';
  const bare = (json: string): string => {
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === 'string' ? parsed : json;
  };
  return against !== undefined && bare(value) === bare(against) ? value : bare(value);
}

const POSITIONAL = new Set(['parent', 'depth']);

const SILENT = new Set(['null', 'false', '""']);

const SILENT_IN: Readonly<Record<string, string>> = { inputPurpose: '"none"', rect: '"box"', origin: '"box"' };

function saysOf(node: Placed): string {
  const fields = [...fieldsOf(node.entry)].filter(([field, value]) => !POSITIONAL.has(field) && field !== 'role' && field !== 'name' && !SILENT.has(value) && SILENT_IN[field] !== value);
  return [`under ${node.parent}`, ...fields.map(([field, value]) => `${field}=${value}`)].join(' ');
}

function compareNodes(scope: Difference['scope'], reference: readonly Entry[], other: readonly Entry[], into: Difference[]): void {
  const { pairs, onlyReference, onlyOther } = align(place(reference), place(other));
  for (const node of onlyReference) into.push({ scope, field: 'node', node: node.label, under: node.parent, reference: saysOf(node), other: 'no node' });
  for (const node of onlyOther) into.push({ scope, field: 'node', node: node.label, under: node.parent, reference: 'no node', other: saysOf(node) });
  for (const [ours, theirs] of pairs) {
    const a = fieldsOf(ours.entry);
    const b = fieldsOf(theirs.entry);
    if (ours.parent !== theirs.parent) into.push({ scope, field: 'parent', node: ours.label, under: ours.parent, reference: ours.parent, other: theirs.parent });
    for (const field of new Set([...a.keys(), ...b.keys()])) {
      if (POSITIONAL.has(field) || a.get(field) === b.get(field)) continue;
      into.push({ scope, field, node: ours.label, under: ours.parent, reference: shown(a.get(field), b.get(field)), other: shown(b.get(field), a.get(field)) });
    }
  }
}

export function compare(reference: Semantics, other: Semantics): Difference[] {
  const raw: Difference[] = [];
  if (reference.documents.length !== other.documents.length) {
    raw.push({ scope: 'raw', field: 'documents', node: 'page', under: 'none', reference: String(reference.documents.length), other: String(other.documents.length) });
  }
  for (let index = 0; index < Math.max(reference.documents.length, other.documents.length); index += 1) {
    compareNodes('raw', reference.documents[index] ?? [], other.documents[index] ?? [], raw);
  }
  const sameNode = (difference: Difference): string => `${difference.field}\n${difference.node}\n${difference.under}`;
  const known = new Map<string, number>();
  for (const difference of raw) known.set(sameNode(difference), (known.get(sameNode(difference)) ?? 0) + 1);
  const tree: Difference[] = [];
  compareNodes('tree', reference.tree, other.tree, tree);
  const projected = tree.filter((difference) => {
    const left = known.get(sameNode(difference)) ?? 0;
    known.set(sameNode(difference), left - 1);
    return left <= 0;
  });
  return [...raw, ...projected];
}

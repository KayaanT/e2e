import { types } from 'node:util';
import type { Tester } from '@vitest/expect';
import { TestError } from '@e2e-dev/core/lib/internal/errors';
import { vitestExpect } from './vitest-expect.ts';

function matchEntries(size: number, exact: (index: number) => number | undefined, equal: (left: number, right: number) => boolean): boolean {
  const owners = new Map<number, number>();
  const unmatched: number[] = [];
  for (let index = 0; index < size; index += 1) {
    const slot = exact(index);
    if (slot !== undefined && equal(index, slot)) owners.set(slot, index);
    else unmatched.push(index);
  }
  for (const start of unmatched) {
    const queue = [start];
    const visited = new Set<number>();
    const parent = new Map<number, { left: number; slot: number }>();
    let matched = false;
    for (const left of queue) {
      for (let right = 0; right < size; right += 1) {
        if (visited.has(right) || !equal(left, right)) continue;
        visited.add(right);
        const owner = owners.get(right);
        if (owner !== undefined) {
          parent.set(owner, { left, slot: right });
          queue.push(owner);
          continue;
        }
        let slot = right;
        let item = left;
        while (item !== start) {
          owners.set(slot, item);
          const previous = parent.get(item)!;
          slot = previous.slot;
          item = previous.left;
        }
        owners.set(slot, start);
        matched = true;
        break;
      }
      if (matched) break;
    }
    if (!matched) return false;
  }
  return true;
}

function isPrimitive(value: unknown): boolean {
  return value === null || (typeof value !== 'object' && typeof value !== 'function');
}

const MAX_ITERATOR_ITEMS = 1_000_000;

function isOneShot(value: unknown): value is Iterator<unknown> & object {
  if (typeof value !== 'object' || value === null || typeof (value as Iterator<unknown>).next !== 'function') return false;
  const iterate = (value as Partial<Iterable<unknown>>)[Symbol.iterator];
  return typeof iterate === 'function' && iterate.call(value) === value;
}

export function collectionEquality(actual: unknown, expected: unknown, testers: Tester[]): boolean | undefined {
  if (!types.isSet(actual) && !types.isMap(actual)) return undefined;
  const active = new Map<object, object>();
  const drained = new WeakMap<object, unknown[]>();
  function itemsOf(source: Iterator<unknown> & object): unknown[] {
    let items = drained.get(source);
    if (items !== undefined) return items;
    items = [];
    drained.set(source, items);
    for (const item of source as IterableIterator<unknown>) {
      if (items.length === MAX_ITERATOR_ITEMS) {
        throw new TestError('INVALID_ARGUMENT', `an iterator inside a Set or a Map yielded more than ${MAX_ITERATOR_ITEMS} items; compare an array of its items instead`);
      }
      items.push(item);
    }
    return items;
  }
  function replayIterators(left: unknown, right: unknown, nested: Tester[]): boolean | undefined {
    if (!isOneShot(left) || !isOneShot(right)) return undefined;
    if (left === right) return true;
    if (left.constructor !== right.constructor) return false;
    if (active.has(left)) return active.get(left) === right;
    active.set(left, right);
    try {
      const { equals } = vitestExpect();
      return equals(itemsOf(left), itemsOf(right), nested) && equals(Object.entries(left), Object.entries(right), nested);
    } finally {
      active.delete(left);
    }
  }
  function compare(left: unknown, right: unknown, nested: Tester[]): boolean | undefined {
    if (!(types.isSet(left) && types.isSet(right)) && !(types.isMap(left) && types.isMap(right))) return undefined;
    if (left.constructor !== right.constructor || left.size !== right.size) return false;
    if (active.has(left)) return active.get(left) === right;
    active.set(left, right);
    try {
      const { equals } = vitestExpect();
      const same = (a: unknown, b: unknown) => Object.is(a, b) || equals(a, b, nested);
      const entries: [key: unknown, value?: unknown][] = types.isMap(left) ? [...left] : Array.from(left, (entry) => [entry]);
      const candidates: [key: unknown, value?: unknown][] = types.isMap(right) ? [...right] : Array.from(right, (entry) => [entry]);
      const size = entries.length;
      const slots = new Map(candidates.map(([key], slot) => [key, slot]));
      const exact = (index: number) => slots.get(entries[index]![0]);
      const equal = (index: number, slot: number): boolean => {
        const [key, value] = entries[index]!;
        const [otherKey, otherValue] = candidates[slot]!;
        return (exact(index) === slot || same(key, otherKey)) && same(value, otherValue);
      };
      if (entries.every((_, index) => { const slot = exact(index); return slot !== undefined && equal(index, slot); })) return true;
      if (entries.every(([key]) => isPrimitive(key)) && candidates.every(([key]) => isPrimitive(key))) return false;
      return matchEntries(size, exact, equal);
    } finally {
      active.delete(left);
    }
  }
  return compare(actual, expected, [replayIterators, ...testers.map((tester) => (tester === collectionEquality ? compare : tester))]);
}

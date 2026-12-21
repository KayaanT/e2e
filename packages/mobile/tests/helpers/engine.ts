import { vi } from 'vitest';
import type { LocatorExpression, SemanticNode } from '@e2e-dev/core/engine';
import type { RawNode } from '../../src/nodes.ts';
import { tvTools } from '../../src/tools.ts';
import { operation, type Harness } from './harness.ts';

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function autoAdvanceTimers(): void {
  vi.useFakeTimers({ now: Date.now(), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setTimerTickMode('nextTimerAsync');
}

export function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T | PromiseLike<T>) => void } {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

export function remoteTool(h: Harness, key: string): Promise<unknown> {
  const execute = tvTools(h.engine).tv_remote!.tool.execute as (input: unknown, options: object) => Promise<unknown>;
  return execute({ key }, { toolCallId: 'c1', messages: [] });
}

export async function observed(h: Harness, name: string): Promise<SemanticNode> {
  const snapshot = await h.handle.observe!({}, operation());
  return named(snapshot.root, name);
}

export function named(root: SemanticNode, name: string): SemanticNode {
  const found = [...walk(root)].find((node) => node.name === name);
  if (found === undefined) throw new Error(`no node named ${name}`);
  return found;
}

export function toggling(base: readonly RawNode[], flips: Readonly<Record<string, readonly number[]>>): { nodes: () => readonly RawNode[]; press: (args: unknown) => void } {
  const flipped = new Set<number>();
  return {
    nodes: () => base.map((node) => (node.index !== undefined && flipped.has(node.index) ? { ...node, value: node.value === '1' ? '0' : '1' } : node)),
    press: (args) => {
      for (const index of flips[(args as { ref: string }).ref.replace(/-s\d+$/, '')] ?? []) {
        if (!flipped.delete(index)) flipped.add(index);
      }
    },
  };
}

export function testIdQuery(value: string): LocatorExpression {
  return { kind: 'query', query: { kind: 'testId', value: { kind: 'string', value, exact: true } } };
}

export function* walk(root: SemanticNode): Generator<SemanticNode> {
  for (const node of root.children ?? []) {
    yield node;
    yield* walk(node);
  }
}

export async function screenRootOf(h: Harness): Promise<SemanticNode> {
  return (await h.handle.observe!({}, operation())).root;
}

import type { ExecutorNode } from '@e2e-dev/core/lib/agent/executor';

export function findNode(node: ExecutorNode | undefined, match: (node: ExecutorNode) => boolean): ExecutorNode | undefined {
  if (node === undefined) return undefined;
  if (match(node)) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, match);
    if (found !== undefined) return found;
  }
  return undefined;
}

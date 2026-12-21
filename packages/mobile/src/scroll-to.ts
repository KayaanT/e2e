import { EngineError, type ScrollDirection, type ScrollEdge } from '@e2e-dev/core/engine';
import type { ProjectedNode } from './nodes.ts';
import type { Rect } from './support.ts';

const RESTLESS_ROLES: ReadonlySet<string> = new Set(['progressbar', 'status']);

const MAX_EDGE_DRAGS = 3;

export const EDGE_DIRECTION: Readonly<Record<ScrollEdge, ScrollDirection>> = { top: 'up', bottom: 'down', left: 'left', right: 'right' };

export interface EdgeDevice {
  drag(count: number): Promise<void>;
  read(): Promise<string | undefined>;
  remainingMs(): number;
}

export async function dragToEdge(device: EdgeDevice, before: string | undefined): Promise<void> {
  let last = before;
  let drags = 0;
  let readMs = 0;
  let dragMs = 0;
  for (let passes = 0; ; passes += 1) {
    const count = Math.min(passes + 1, MAX_EDGE_DRAGS);
    if (passes > 0 && device.remainingMs() < readMs + dragMs * count) {
      const reason = last === undefined
        ? `the screen was read with nodes left out (agent-device truncated it) after ${drags} drags, so the edge could not be confirmed`
        : `the content was still moving after ${drags} drags when the budget ran out`;
      throw new EngineError('OPERATION_TIMEOUT', reason, { retryable: false });
    }
    const dragStarted = Date.now();
    await device.drag(count);
    drags += count;
    const readStarted = Date.now();
    dragMs = (readStarted - dragStarted) / count;
    const after = await device.read();
    readMs = Date.now() - readStarted;
    if (after !== undefined && after === last) return;
    last = after;
  }
}

export function regionSignature(index: readonly ProjectedNode[], region: Rect): string {
  const lines: string[] = [];
  for (const { node } of index) {
    const rect = node.rect;
    if (rect === undefined || (node.role !== undefined && RESTLESS_ROLES.has(node.role))) continue;
    if (rect.x >= region.x + region.width || rect.x + rect.width <= region.x) continue;
    if (rect.y >= region.y + region.height || rect.y + rect.height <= region.y) continue;
    const box = [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(',');
    lines.push([node.role ?? '', node.name ?? '', node.text ?? '', node.value ?? '', node.testId ?? '', box].join('\u0000'));
  }
  return lines.join('\n');
}

export function clipTo(rect: Rect, size: { readonly width: number; readonly height: number }): Rect {
  const x = Math.max(0, rect.x);
  const y = Math.max(0, rect.y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(size.width, rect.x + rect.width) - x),
    height: Math.max(0, Math.min(size.height, rect.y + rect.height) - y),
  };
}

export function above(region: Rect, top: number | undefined): Rect {
  if (top === undefined || top >= region.y + region.height) return region;
  return { ...region, height: Math.max(0, top - region.y) };
}

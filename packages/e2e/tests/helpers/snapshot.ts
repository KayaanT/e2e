import type { EngineSnapshot, ObservationPixels, SemanticNode } from '@e2e-dev/core/lib/engine/index';

const SNAPSHOT_VIEWPORT = { width: 1280, height: 720 } as const;

export function snapshot(
  nodes: readonly SemanticNode[],
  extra: Partial<Omit<EngineSnapshot, 'root'>> = {},
): EngineSnapshot {
  const [first] = nodes;
  const root: SemanticNode =
    nodes.length === 1 && first !== undefined
      ? first
      : { ref: { id: 'root', revision: '' }, role: 'root', children: nodes };
  return { root, viewport: SNAPSHOT_VIEWPORT, ...extra };
}

export const PNG_1X1 = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

export const TINY_PIXELS: ObservationPixels = { data: PNG_1X1, mediaType: 'image/png', scale: 1 };

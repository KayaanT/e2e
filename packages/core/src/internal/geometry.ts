import type { SemanticNode, ViewportPoint, ViewportSize } from '../engine/contract.ts';
import type { ScreenCoordinate, ScreenPoint } from '../types.ts';
import { TestError } from './errors.ts';

export type Box = NonNullable<SemanticNode['rect']>;

export function requireFinitePoint(point: unknown, what: string): ViewportPoint {
  const x = (point as { x?: unknown } | undefined)?.x;
  const y = (point as { y?: unknown } | undefined)?.y;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new TestError('INVALID_ARGUMENT', `${what} requires a point { x, y } of finite numbers`);
  }
  return { x, y };
}

export const VIEWPORT_LIMITS = { min: 200, max: 4096 } as const;

export function requireViewportSize(size: unknown): ViewportSize {
  const width = (size as { width?: unknown } | undefined)?.width;
  const height = (size as { height?: unknown } | undefined)?.height;
  const fits = (side: unknown): side is number =>
    Number.isInteger(side) && (side as number) >= VIEWPORT_LIMITS.min && (side as number) <= VIEWPORT_LIMITS.max;
  if (!fits(width) || !fits(height)) {
    throw new TestError(
      'INVALID_ARGUMENT',
      `resize requires { width, height } in whole CSS pixels from ${String(VIEWPORT_LIMITS.min)} to ${String(VIEWPORT_LIMITS.max)}`,
    );
  }
  return { width, height };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampToViewport(
  point: ViewportPoint,
  viewport: ViewportSize,
): ViewportPoint {
  return {
    x: clamp(Math.round(point.x), 0, Math.max(0, viewport.width - 1)),
    y: clamp(Math.round(point.y), 0, Math.max(0, viewport.height - 1)),
  };
}

const PERCENTAGE = /^\d+(?:\.\d+)?%$/;

export function isPercentage(value: unknown): value is `${number}%` {
  return typeof value === 'string' && PERCENTAGE.test(value) && Number.parseFloat(value) <= 100;
}

export function isPixelPoint(point: ScreenPoint): point is ViewportPoint {
  return typeof point.x === 'number' && typeof point.y === 'number';
}

export function resolveScreenPoint(point: ScreenPoint, viewport: ViewportSize): ViewportPoint {
  return { x: resolveCoordinate(point.x, viewport.width), y: resolveCoordinate(point.y, viewport.height) };
}

function resolveCoordinate(value: ScreenCoordinate, size: number): number {
  if (typeof value === 'number') return value;
  return clamp(Math.round((Number.parseFloat(value) / 100) * size), 0, Math.max(0, size - 1));
}

export function containsPoint(box: Box, point: ViewportPoint): boolean {
  return point.x >= box.x && point.x < box.x + box.width && point.y >= box.y && point.y < box.y + box.height;
}

export function overlapShare(a: Box, b: Box): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const shared = width * height;
  const union = a.width * a.height + b.width * b.height - shared;
  return union <= 0 ? 0 : shared / union;
}

export function viewportShare(box: Box, viewport: ViewportSize): number {
  if (viewport.width <= 0 || viewport.height <= 0) return 0;
  const width = Math.min(box.x + box.width, viewport.width) - Math.max(box.x, 0);
  const height = Math.min(box.y + box.height, viewport.height) - Math.max(box.y, 0);
  if (width <= 0 || height <= 0) return 0;
  return clamp((width * height) / (viewport.width * viewport.height), 0, 1);
}

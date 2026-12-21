import type { ScrollDirection, SwipeAction } from '../engine/contract.ts';
import { asEngineError, TestError } from './errors.ts';
import { isInputBudgetTimeout, isOperationTimeout } from './time.ts';

export const SWIPE = { distance: 0.5, durationMs: 400 } as const;

const DIRECTIONS: ReadonlySet<unknown> = new Set<ScrollDirection>(['up', 'down', 'left', 'right']);

export function swipeAction(
  api: string,
  direction: ScrollDirection,
  options: { readonly distance?: number; readonly duration?: number } | undefined,
  defaults: { readonly distance: number; readonly durationMs: number },
): SwipeAction {
  const receivedDirection: unknown = direction;
  if (!DIRECTIONS.has(receivedDirection)) {
    throw new TestError('INVALID_ARGUMENT', `${api} direction must be 'up', 'down', 'left', or 'right', got ${String(receivedDirection)}`);
  }

  const distance = options?.distance === undefined ? defaults.distance : options.distance;
  if (typeof distance !== 'number' || !(distance > 0 && distance <= 1)) {
    throw new TestError('INVALID_ARGUMENT', `${api} distance must be a number above 0 and at most 1, got ${String(distance)}`);
  }

  return {
    kind: 'swipe',
    direction,
    distance,
    durationMs: validateSwipeDuration(api, options?.duration) ?? defaults.durationMs,
  };
}

export function validateSwipeDuration(api: string, duration: number | undefined): number | undefined {
  if (duration === undefined) return undefined;
  if (!Number.isInteger(duration) || duration < 16 || duration > 10_000) {
    throw new TestError('INVALID_ARGUMENT', `${api} duration must be an integer from 16 through 10000, got ${String(duration)}`);
  }
  return duration;
}

export const SCROLL_INTO_VIEW_LIMIT_MS = 10_000;

export function scrollIntoViewGaveUp(cause: unknown): boolean {
  return isOperationTimeout(cause) || isInputBudgetTimeout(cause) || asEngineError(cause)?.code === 'NOT_ACTIONABLE';
}

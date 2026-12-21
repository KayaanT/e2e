import type { LocatorActionKind, PointerAction, PointerActionKind, ViewportPoint } from '@e2e-dev/core/engine';
import type { AgentDeviceClient } from './options.ts';
import { unsupported, type InputBudget } from './support.ts';

export const DEFAULT_LONG_PRESS_MS = 1_000;

export const MAX_TAP_COUNT = 200;

export const DEVICE_ACTIONS: readonly LocatorActionKind[] = [
  'tap',
  'doubleTap',
  'multiTap',
  'longPress',
  'fill',
  'clear',
  'press',
  'check',
  'uncheck',
  'focus',
  'hover',
  'dragTo',
  'swipe',
  'scrollTo',
  'scrollIntoView',
];

export const DEVICE_POINTER_ACTIONS: readonly PointerActionKind[] = ['tap', 'doubleTap', 'longPress', 'swipeTo'];

export function pointerInteraction(
  client: AgentDeviceClient,
  point: ViewportPoint,
  action: PointerAction,
  settle: Record<string, unknown>,
  stabilization: Record<string, unknown>,
  input: InputBudget,
): Promise<unknown> {
  const at = { x: point.x, y: point.y };
  switch (action.kind) {
    case 'tap':
      return input.press(client, { ...at, ...settle });
    case 'doubleTap':
      return input.press(client, { ...at, count: 2, ...settle });
    case 'longPress':
      return input.send(
        () => client.interactions.longPress({ ...at, ...settle, durationMs: action.durationMs ?? DEFAULT_LONG_PRESS_MS }),
        action.durationMs ?? DEFAULT_LONG_PRESS_MS,
      );
    case 'swipeTo': {
      const to = { x: action.target.x, y: action.target.y };
      const durationMs = action.durationMs;
      if (durationMs !== undefined) {
        return input.swipe(() => client.interactions.pan({
          x: at.x,
          y: at.y,
          dx: to.x - at.x,
          dy: to.y - at.y,
          durationMs,
        }), durationMs);
      }
      return input.swipe(() => client.interactions.swipe({ from: at, to, ...stabilization }));
    }
    case 'secondaryTap':
    case 'hover':
    case 'dragTo':
    case 'swipe':
      throw unsupported(`agent-device cannot perform "${action.kind}" at a bare point`);
  }
}

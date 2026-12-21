import type { RecordedAction } from '../cache/trace.ts';
import { parseKey, type KeyName } from '../engine/contract.ts';
import type { RecordableAction } from './actions.ts';

export type SettleMode = 'raw' | 'after-change' | 'held-still';

export const HELD_STILL_MS = 1_000;

const FULL_CHANGE_WAIT_MS = 2_000;

const BRIEF_CHANGE_WAIT_MS = 500;

interface SettleAfter {
  readonly changeWaitMs?: number;
  readonly look: SettleMode;
}

export const SETTLE_AFTER: Record<RecordedAction['name'], SettleAfter> = {
  tap: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  doubleTap: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  longPress: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  secondaryTap: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  hover: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  type: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'after-change' },
  typeSecret: { look: 'held-still' },
  press: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  select: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  check: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  drag: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  upload: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  scroll: { changeWaitMs: BRIEF_CHANGE_WAIT_MS, look: 'held-still' },
  scrollTo: { changeWaitMs: BRIEF_CHANGE_WAIT_MS, look: 'held-still' },
  scrollUntil: { changeWaitMs: BRIEF_CHANGE_WAIT_MS, look: 'held-still' },
  navigate: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  back: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  resize: { changeWaitMs: BRIEF_CHANGE_WAIT_MS, look: 'held-still' },
  switchTab: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  closeTab: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  tapAt: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  hoverAt: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  dragAt: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  swipeAt: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  typeText: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'after-change' },
  pressKey: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  dismissKeyboard: { changeWaitMs: FULL_CHANGE_WAIT_MS, look: 'held-still' },
  tool: { changeWaitMs: BRIEF_CHANGE_WAIT_MS, look: 'held-still' },
  callTool: { changeWaitMs: BRIEF_CHANGE_WAIT_MS, look: 'held-still' },
};

export function changeWaitAfter(
  action: RecordableAction | { readonly name: 'tool' },
  options: { readonly replaying?: boolean } = {},
): number | undefined {
  return options.replaying === true && movesCaretOnly(action) ? undefined : SETTLE_AFTER[action.name].changeWaitMs;
}

function movesCaretOnly(action: RecordableAction | { readonly name: 'tool' }): boolean {
  if (action.name !== 'press') return false;
  const { role, states } = action.node;
  return (role === 'textbox' || role === 'searchbox') &&
    states?.focused === true &&
    states.expanded === undefined &&
    states.readonly !== true &&
    isCaretKey(action.key);
}

const CARET_KEYS: ReadonlySet<KeyName> = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

function isCaretKey(key: string): boolean {
  const parsed = parseKey(key);
  if (parsed === undefined || parsed.modifiers.includes('Alt')) return false;
  if (parsed.key.kind === 'named') return CARET_KEYS.has(parsed.key.name);
  return parsed.key.char === 'a' && parsed.modifiers.length === 1 && parsed.modifiers[0] !== 'Shift';
}

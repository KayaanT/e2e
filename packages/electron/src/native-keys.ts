import { parseKey, type KeyModifier, type KeyName, type ParsedKey } from '@e2e-dev/core/engine';
import { unsupported } from './errors.ts';

const KEY_NAMES: Readonly<Record<KeyName, string | undefined>> = {
  Enter: 'return',
  Escape: 'escape',
  Tab: 'tab',
  Backspace: 'backspace',
  Delete: 'forwarddelete',
  Insert: undefined,
  Space: 'space',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  F1: 'f1',
  F2: 'f2',
  F3: 'f3',
  F4: 'f4',
  F5: 'f5',
  F6: 'f6',
  F7: 'f7',
  F8: 'f8',
  F9: 'f9',
  F10: 'f10',
  F11: 'f11',
  F12: 'f12',
};

const PUNCTUATION = new Set([',', '.', '/', ';', "'", '[', ']', '\\', '-', '=', '`']);

const MODIFIER_NAMES: Readonly<Record<KeyModifier, string>> = {
  Shift: 'shift',
  Control: 'ctrl',
  Alt: 'alt',
  Meta: 'cmd',
  ControlOrMeta: 'cmd',
};

const REFUSED: readonly { readonly key: string; readonly modifiers: readonly string[] }[] = [
  { key: 'q', modifiers: ['cmd'] },
  { key: 'escape', modifiers: ['cmd', 'alt'] },
  { key: 'backspace', modifiers: ['cmd', 'shift'] },
];

function nativeKeyName(key: ParsedKey['key']): string | undefined {
  if (key.kind === 'named') return KEY_NAMES[key.name];
  if (key.char === ' ') return 'space';
  return /^[A-Za-z0-9]$/.test(key.char) || PUNCTUATION.has(key.char) ? key.char : undefined;
}

export function nativeCombo(key: string, held: Iterable<KeyModifier> = []): string {
  const parsed = parseKey(key);
  if (parsed === undefined) throw unsupported(`"${key}" is not a key in the press grammar`);
  const name = nativeKeyName(parsed.key);
  if (name === undefined) throw unsupported(`a native key press cannot press "${key}": name a letter, a digit, US punctuation, or a key such as "Enter" or "F5"`);
  const modifiers = [...held, ...parsed.modifiers].map((modifier) => MODIFIER_NAMES[modifier]);
  const pressed = name.toLowerCase();
  if (REFUSED.some((shortcut) => shortcut.key === pressed && shortcut.modifiers.every((modifier) => modifiers.includes(modifier)))) {
    throw unsupported(`a native key press refuses "${key}", a shortcut that quits, logs out, or force-quits; to run the app's Quit item, use app.menu.click()`);
  }
  return [...new Set(modifiers), name].join('+');
}

import { EngineError, parseKey, type KeyModifier, type KeyName, type ParsedKey } from '@e2e-dev/core/engine';
import type { DesktopPlatform } from './options.ts';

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

const WINDOWS_KEY_NAMES: Readonly<Record<KeyName, string | undefined>> = { ...KEY_NAMES, Insert: 'insert' };

const PUNCTUATION = new Set([',', '.', '/', ';', "'", '[', ']', '\\', '-', '=', '`']);

function keyName(key: ParsedKey['key'], platform: DesktopPlatform): string | undefined {
  if (key.kind === 'named') return (platform === 'windows' ? WINDOWS_KEY_NAMES : KEY_NAMES)[key.name];
  if (key.char === ' ') return 'space';
  return /^[A-Za-z0-9]$/.test(key.char) || PUNCTUATION.has(key.char) ? key.char : undefined;
}

function modifierName(modifier: KeyModifier, platform: DesktopPlatform): string {
  switch (modifier) {
    case 'Shift':
      return 'shift';
    case 'Control':
      return 'ctrl';
    case 'Alt':
      return 'alt';
    case 'Meta':
      return platform === 'windows' ? 'win' : 'cmd';
    case 'ControlOrMeta':
      return platform === 'windows' ? 'ctrl' : 'cmd';
  }
}

type Shortcut = { readonly key: string; readonly modifiers: readonly string[] };

const REFUSED_SHORTCUTS: Readonly<Record<DesktopPlatform, readonly Shortcut[]>> = {
  macos: [
    { key: 'q', modifiers: ['cmd'] },
    { key: 'escape', modifiers: ['cmd', 'alt'] },
    { key: 'backspace', modifiers: ['cmd', 'shift'] },
  ],
  windows: [
    { key: 'f4', modifiers: ['alt'] },
    { key: 'forwarddelete', modifiers: ['ctrl', 'alt'] },
    { key: 'tab', modifiers: ['alt'] },
    { key: 'escape', modifiers: ['alt'] },
    { key: 'escape', modifiers: ['ctrl', 'shift'] },
  ],
};

const REFUSED_MODIFIERS: Readonly<Record<DesktopPlatform, readonly string[]>> = { macos: [], windows: ['win'] };

const OS_NAMES: Readonly<Record<DesktopPlatform, string>> = { macos: 'macOS', windows: 'Windows' };

export function toCombo(key: string, platform: DesktopPlatform): string {
  const parsed = parseKey(key);
  if (parsed === undefined) throw new EngineError('UNSUPPORTED_CAPABILITY', `"${key}" is not a key in the press grammar`, { retryable: false });
  const name = keyName(parsed.key, platform);
  if (name === undefined) {
    throw new EngineError('UNSUPPORTED_CAPABILITY', `the desktop engine cannot press "${key}" on ${OS_NAMES[platform]}`, { retryable: false });
  }
  const modifiers = parsed.modifiers.map((modifier) => modifierName(modifier, platform));
  const pressed = name.toLowerCase();
  if (REFUSED_SHORTCUTS[platform].some((shortcut) => shortcut.key === pressed && shortcut.modifiers.every((modifier) => modifiers.includes(modifier)))) {
    throw new EngineError('UNSUPPORTED_CAPABILITY', `the desktop engine refuses to press "${key}", a shortcut that quits, logs out, force-quits, locks the session, or switches away from the app; end the app with app.close()`, { retryable: false });
  }
  if (modifiers.some((modifier) => REFUSED_MODIFIERS[platform].includes(modifier))) {
    throw new EngineError('UNSUPPORTED_CAPABILITY', `the desktop engine refuses to press "${key}": a shortcut with the Windows key is Windows' own, not the app's`, { retryable: false });
  }
  return [...modifiers, name].join('+');
}

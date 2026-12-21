import { KEY_MODIFIERS, KEY_NAMES, parseKey } from '../engine/contract.ts';
import { isSecret } from '../secrets.ts';
import { ConfigurationError, TestError } from './errors.ts';

export function requireKey(key: unknown, label?: string): asserts key is string {
  if (typeof key === 'string' && parseKey(key) !== undefined) return;
  throw new TestError(
    'INVALID_ARGUMENT',
    `press key ${label ?? JSON.stringify(key)} is not a key: use zero or more modifiers (${KEY_MODIFIERS.join(', ')}) ` +
      `and one key joined by "+", where the key is a single character or one of ${KEY_NAMES.join(', ')} ` +
      '(for example "Enter", "Control+a", "Shift+Tab")',
  );
}

const MODIFIER = new RegExp(`^(?:${[...KEY_MODIFIERS, 'AltGraph'].join('|')})$`);

const NAMED_KEY = new RegExp(
  `^(?:${[...KEY_NAMES, ...KEY_MODIFIERS].join('|')}|` +
    'Key[A-Z]|Digit[0-9]|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter|Equal|Comma|ParenLeft|ParenRight)|' +
    'F(?:[1-9]|1[0-9]|2[0-4])|Arrow(?:Up|Down|Left|Right)|Page(?:Up|Down)|AudioVolume(?:Mute|Up|Down)|' +
    'Media(?:PlayPause|Stop|TrackNext|TrackPrevious)|(?:Shift|Control|Alt|Meta)(?:Left|Right)|' +
    'AltGraph|CapsLock|NumLock|ScrollLock|PrintScreen|Pause|ContextMenu|Insert|Delete|Home|End|Clear|Help|' +
    'Space|Tab|Enter|Escape|Backspace|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|' +
    'Quote|Comma|Period|Slash|IntlBackslash)$',
);

/**
 * A key as a step's label shows it: a named key or a chord of modifiers
 * and one key (`Shift+Tab`, `ControlOrMeta+KeyA`, `Control+a`) as written; anything else, a single
 * character or text, as its length, since it can be part of a value typed
 * key by key. A non-string is labeled nothing: it is never turned into
 * text, so a secret handle is refused by the step before anything reads it.
 */
export function keyLabel(key: unknown): string {
  if (typeof key !== 'string') return '';
  if (NAMED_KEY.test(key)) return key;
  const parts = key.split('+');
  const last = parts.pop() ?? '';
  if (parts.length > 0 && parts.every((part) => MODIFIER.test(part)) && (NAMED_KEY.test(last) || [...last].length === 1)) return key;
  const length = [...key].length;
  return `${String(length)} ${length === 1 ? 'char' : 'chars'}`;
}

/** Check every key before dispatch, including prototype methods that use private fields. */
export function guardKeyboard<T extends object>(keyboard: T, owner = 'screen'): T {
  return new Proxy({ ...keyboard }, {
    get(_target, name) {
      const method: unknown = Reflect.get(keyboard, name);
      if (typeof method !== 'function' || Object.hasOwn(Object.prototype, name)) return method;
      return async (...args: unknown[]): Promise<unknown> => {
        if (args.some(isSecret)) throw new ConfigurationError('POLICY_DENIED', `${owner}.keyboard.${String(name)} cannot take a secret: fill it into a field with locator.fill`);
        return Reflect.apply(method, keyboard, args);
      };
    },
  });
}

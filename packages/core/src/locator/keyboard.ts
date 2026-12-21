import { TestError } from '../internal/errors.ts';
import { guardKeyboard, keyLabel } from '../internal/keys.ts';
import { rejectUnknownOptions } from '../internal/options.ts';
import type { ActionOptions, Keyboard } from '../types.ts';
import type { ScreenContext } from './screen.ts';

export function createKeyboard(context: ScreenContext): Keyboard {
  const { engine, steps } = context;
  return guardKeyboard<Keyboard>({
    type: async (text, options) => {
      if (typeof text !== 'string') throw new TestError('INVALID_ARGUMENT', 'keyboard.type requires a string');
      rejectUnknownOptions('keyboard.type', options, ['timeout']);
      return steps.run('screen', 'keyboard.type', `${text.length} chars`, () => engine.typeText(text, options?.timeout));
    },
    press: async (key, options) => {
      if (typeof key !== 'string') throw new TestError('INVALID_ARGUMENT', 'keyboard.press requires a key such as "Enter" or "Shift+Tab"');
      rejectUnknownOptions('keyboard.press', options, ['timeout']);
      return steps.run('screen', 'keyboard.press', keyLabel(key), () => engine.pressKey(key, options?.timeout));
    },
    ...(engine.session.verbs.has('dismissKeyboard')
      ? {
          dismiss: async (options?: ActionOptions): Promise<void> => {
            rejectUnknownOptions('keyboard.dismiss', options, ['timeout']);
            return steps.run('screen', 'keyboard.dismiss', '', () => engine.dismissKeyboard(options?.timeout));
          },
        }
      : {}),
  });
}

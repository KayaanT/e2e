import type { Screen } from '@e2e-dev/core/engine';
import { describe, expect, it, vi } from 'vitest';
import { electronExtension } from '../../src/electron.ts';
import type { ElectronSurface } from '../../src/surface.ts';
import { testSteps } from './helpers/steps.ts';

/** `context` over a surface that records the native and menu calls it is asked for, which the checks run before on every OS. */
function members() {
  const surface = { pressKey: vi.fn((_key: string) => Promise.resolve()), pressNativeKey: vi.fn((_key: string) => Promise.resolve()), clickMenu: vi.fn(() => Promise.resolve()) };
  // The keyboard and the menu read no locator, so the focused screen is never read.
  return { surface, context: electronExtension(surface as unknown as ElectronSurface, testSteps(5_000), {} as Screen).context! };
}

describe('context.keyboard.press({ native })', () => {
  it('presses natively only for true, and refuses anything but a boolean before any press', async () => {
    const { surface, context } = members();
    await context.keyboard.press('a', { native: true });
    await context.keyboard.press('b');
    expect(surface.pressNativeKey).toHaveBeenCalledTimes(1);
    expect(surface.pressNativeKey.mock.calls[0]?.[0]).toBe('a');
    expect(surface.pressKey).toHaveBeenCalledTimes(1);
    expect(surface.pressKey.mock.calls[0]?.[0]).toBe('b');
    await expect(context.keyboard.press('a', { native: 'true' as unknown as boolean })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining('takes a boolean') });
    expect(surface.pressNativeKey).toHaveBeenCalledTimes(1);
    expect(surface.pressKey).toHaveBeenCalledTimes(1);
  });
});

describe('context.menu.click(path)', () => {
  it('takes a non-empty path of strings and RegExps, and refuses any other before it reads the menu', async () => {
    const { surface, context } = members();
    await context.menu.click(['File', /^Save/]);
    expect(surface.clickMenu).toHaveBeenCalledTimes(1);
    // A hole reads as undefined, which `every` alone would skip.
    const holed: string[] = [];
    holed[1] = 'Save';
    for (const path of [[], 'File', ['File', 1], holed, [undefined]] as unknown as string[][]) {
      await expect(context.menu.click(path), JSON.stringify(path)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining("the item's path") });
    }
    expect(surface.clickMenu).toHaveBeenCalledTimes(1);
  });
});

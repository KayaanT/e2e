import { FIRST_SCREEN, type Screen } from '@e2e-dev/core/engine';
import { describe, expect, it } from 'vitest';
import { createScreenMembers } from '../../src/screen-members.ts';
import type { ElectronSurface } from '../../src/surface.ts';
import { testSteps } from './helpers/steps.ts';
import { call, testSurface } from './helpers/surface.ts';

/** A screen's members, with steps whose calls name `screen`. */
function members(surface: ElectronSurface, screen: string) {
  return createScreenMembers(surface, {} as Screen, testSteps(1_000, { screenId: screen }));
}

describe('a screen of an app that is not running', () => {
  it('fails url(), evaluate(), and reload() with ACTION_FAILED, on `screen` and on a window by id', async () => {
    const surface = testSurface();
    const notRunning = { code: 'ACTION_FAILED', message: expect.stringMatching(/the app is not running/) };
    await expect(members(surface, FIRST_SCREEN).url()).rejects.toMatchObject(notRunning);
    await expect(members(surface, FIRST_SCREEN).evaluate(() => 1)).rejects.toMatchObject(notRunning);
    await expect(members(surface, FIRST_SCREEN).reload()).rejects.toMatchObject(notRunning);
    const closed = { code: 'ACTION_FAILED', message: expect.stringMatching(/has closed/) };
    await expect(members(surface, '1').url()).rejects.toMatchObject(closed);
    await expect(members(surface, '1').evaluate(() => 1)).rejects.toMatchObject(closed);
  });

  it('fails focus and close the same way, and input with INVALID_STATE', async () => {
    const surface = testSurface();
    expect(() => surface.screenWindow(FIRST_SCREEN)).toThrow(expect.objectContaining({ code: 'ACTION_FAILED', message: expect.stringMatching(/the app is not running/) }));
    expect(() => surface.screenWindow('1')).toThrow(expect.objectContaining({ code: 'ACTION_FAILED' }));
    await expect(surface.pressKey('Enter', call(1_000, undefined, FIRST_SCREEN))).rejects.toMatchObject({ code: 'INVALID_STATE', message: expect.stringMatching(/the app is not running/) });
  });
});

describe('screens.list', () => {
  it('lists a window that left the app\'s directory with no title', async () => {
    const surface = testSurface();
    const page = (address: string, title: string) => ({ url: () => address, title: async () => title, isClosed: () => false, on: () => undefined });
    const windows = (surface as unknown as { windowList: { add(page: unknown): unknown } }).windowList;
    windows.add(page('https://app.example/', 'Checkout'));
    // No app directory is known here, so every local file is outside it.
    windows.add(page('file:///Users/someone/notes.html', 'Private notes'));
    expect((await surface.screens(call())).map(({ title, location, focused }) => [title, location, focused])).toEqual([
      ['Checkout', 'https://app.example/', true],
      ['', 'file:///Users/someone/notes.html', false],
    ]);
  });
});

/**
 * What this engine adds to each `screen` of a `context`: the window's own
 * URL, a CSS locator in it, code run in its page, and its reload. The harness makes one
 * per screen, over a context whose operations name that window, and copies
 * these onto the core screen.
 */

import { ConfigurationError, type EngineFixtureContext, type FixtureOperation } from '@e2e-dev/core/engine';
import { holdsSecret, selectorLocator } from './fixture-arguments.ts';
import type { ElectronScreen } from './fixtures.ts';
import type { ElectronSurface } from './surface.ts';
import type { AppWindow } from './windows.ts';

/** What `ElectronScreen` has beside the core screen. */
export type ElectronScreenMembers = Pick<ElectronScreen, 'url' | 'locator' | 'evaluate' | 'reload'>;

export function createScreenMembers(surface: ElectronSurface, context: EngineFixtureContext): ElectronScreenMembers {
  // Read per call: the first window is another one after a relaunch.
  const window = (): AppWindow => surface.screenWindow(context.operation().screen);
  const resource: FixtureOperation = { kind: 'resource' };
  return context.fixture<ElectronScreenMembers>('screen', {
    url: async () => window().page.url(),
    locator: (selector) => selectorLocator(context, selector, 'screen.locator()'),
    async evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R> {
      if (holdsSecret(arg)) throw new ConfigurationError('POLICY_DENIED', 'screen.evaluate cannot take a secret as its argument: fill it into a field with locator.fill');
      return await surface.evaluateInWindow(window(), fn, arg as A, context.operation(), 'screen.evaluate');
    },
    reload: async () => surface.reloadWindow(window(), context.operation(), 'screen.reload'),
  }, { url: resource, evaluate: resource, reload: resource });
}

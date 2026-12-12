import { test as base } from 'e2e';
import type config from '../e2e.config.ts';

export const test = base.extend<{ signedOut: void }, {}, typeof config>({
  /** Signs the app out. On iOS, the keychain is cleared first, since `app.clearState()` doesn't clear it. */
  signedOut: async ({ app, context }, use) => {
    if (context.platform === 'ios') {
      await context.clearKeychain();
    }

    await app.clearState();
    await use();
  },
});

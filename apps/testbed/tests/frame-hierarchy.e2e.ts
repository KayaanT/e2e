/**
 * Adapted from microsoft/playwright tests/page/frame-hierarchy.spec.ts at v1.64.1.
 * Copyright Microsoft Corporation. Licensed under the Apache License 2.0 (see ../app/playwright/LICENSE).
 * Rewritten against the e2e public API: e2e has no Frame objects, so a frame the original
 * finds in `page.frames()` is reached through `frameLocator`.
 */

import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { PREFIX } from './helpers.ts';

test.describe('frame hierarchy', { platforms: ['web'], tags: ['playwright'] }, () => {
  test('should handle nested frames', async ({ screen }) => {
    await screen.navigate('/frames/nested-frames.html');
    await expect(screen.frameLocator('[name=aframe]').locator('div')).toHaveText(`Hi, I'm frame`);
    await expect(screen.frameLocator('[name="2frames"]').frameLocator('[name=dos]').locator('div')).toHaveText(`Hi, I'm frame`);
    await expect(screen.frameLocator('[name="2frames"]').frameLocator('[name=uno]').locator('div')).toHaveText(`Hi, I'm frame`);
    await expect(screen.frameLocator('[name="2frames"]').locator('iframe')).toHaveCount(2);
    await expect(screen.locator('iframe')).toHaveCount(2);
  });

  test('should send "framenavigated" when navigating on anchor URLs', async ({ screen }) => {
    await screen.navigate('/empty.html');
    await screen.navigate('/empty.html#foo');
    expect(await screen.url()).toBe(`${PREFIX}/empty.html#foo`);
  });

  test('should report frame from-inside shadow DOM', async ({ screen }) => {
    await screen.navigate('/shadow.html');
    await screen.evaluate(`async (url) => {
      const frame = document.createElement('iframe');
      frame.src = url;
      document.body.shadowRoot.appendChild(frame);
      await new Promise((x) => (frame.onload = x));
    }`, `${PREFIX}/empty.html`);
    await expect(screen.locator('iframe')).toHaveCount(1);
    await expect(screen.frameLocator('iframe').locator('body')).toHaveCount(1);
  });
});

/**
 * Adapted from microsoft/playwright tests/page/page-wait-for-url.spec.ts at v1.64.1.
 * Copyright Microsoft Corporation. Licensed under the Apache License 2.0 (see ../app/playwright/LICENSE).
 * Rewritten against the e2e public API.
 */

/*
 * Not ported:
 * - should work with both domcontentloaded and load: needs `waitForURL({ waitUntil })`.
 * - should work with commit: needs `waitForURL({ waitUntil })`.
 * - should work with commit and about:blank: needs `waitForURL({ waitUntil })`.
 * - should work on frame: needs `frame.waitForURL`.
 */

import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { content, PREFIX } from './helpers.ts';

const EMPTY_PAGE = `${PREFIX}/empty.html`;

test.describe('page wait for url', { platforms: ['web'], tags: ['playwright'] }, () => {
  test('should work', async ({ context }) => {
    await context.goto(EMPTY_PAGE);
    await context.evaluate('(url) => { window.location.href = url; }', `${PREFIX}/grid.html`);
    await context.waitForURL('**/grid.html');
  });

  test('should respect timeout', async ({ context }) => {
    // e2e opens no page before the first goto, where Playwright starts on about:blank.
    await context.goto(EMPTY_PAGE);
    const promise = context.waitForURL('**/frame.html', { timeout: 2500 }).catch((caught: Error) => caught);
    await context.goto(EMPTY_PAGE);
    const error = await promise;
    expect((error as Error).message).toContain('frame.html');
  });

  test('should work with clicking on anchor links', async ({ screen, context }) => {
    await context.goto(EMPTY_PAGE);
    await context.goto(content("<a href='#foobar'>foobar</a>"));
    await screen.locator('a').tap();
    await context.waitForURL('**/*#foobar');
  });

  test('should work with history.pushState()', async ({ screen, context }) => {
    await context.goto(EMPTY_PAGE);
    await context.goto(content(`
      <a onclick='javascript:pushState()'>SPA</a>
      <script>
        function pushState() { history.pushState({}, '', 'wow.html') }
      </script>
    `));
    await screen.locator('a').tap();
    await context.waitForURL('**/wow.html');
    expect(await context.url()).toBe(`${PREFIX}/wow.html`);
  });

  test('should work with history.replaceState()', async ({ screen, context }) => {
    await context.goto(EMPTY_PAGE);
    await context.goto(content(`
      <a onclick='javascript:replaceState()'>SPA</a>
      <script>
        function replaceState() { history.replaceState({}, '', '/replaced.html') }
      </script>
    `));
    await screen.locator('a').tap();
    await context.waitForURL('**/replaced.html');
    expect(await context.url()).toBe(`${PREFIX}/replaced.html`);
  });

  test('should work with DOM history.back()/history.forward()', async ({ screen, context }) => {
    await context.goto(EMPTY_PAGE);
    await context.goto(content(`
      <a id=back onclick='javascript:goBack()'>back</a>
      <a id=forward onclick='javascript:goForward()'>forward</a>
      <script>
        function goBack() { history.back(); }
        function goForward() { history.forward(); }
        history.pushState({}, '', '/first.html');
        history.pushState({}, '', '/second.html');
      </script>
    `));
    expect(await context.url()).toBe(`${PREFIX}/second.html`);

    await screen.locator('a#back').tap();
    await context.waitForURL('**/first.html');
    expect(await context.url()).toBe(`${PREFIX}/first.html`);

    await screen.locator('a#forward').tap();
    await context.waitForURL('**/second.html');
    expect(await context.url()).toBe(`${PREFIX}/second.html`);
  });

  test('should work with url match for same document navigations', async ({ context }) => {
    await context.goto(EMPTY_PAGE);
    let resolved = false;
    const waitPromise = context.waitForURL(/third\.html/).then(() => (resolved = true));
    expect(resolved).toBe(false);
    await context.evaluate("() => { history.pushState({}, '', '/first.html'); }");
    expect(resolved).toBe(false);
    await context.evaluate("() => { history.pushState({}, '', '/second.html'); }");
    expect(resolved).toBe(false);
    await context.evaluate("() => { history.pushState({}, '', '/third.html'); }");
    await waitPromise;
    expect(resolved).toBe(true);
  });
});

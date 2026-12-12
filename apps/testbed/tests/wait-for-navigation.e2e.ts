/**
 * Adapted from microsoft/playwright tests/page/page-wait-for-navigation.spec.ts at v1.64.1.
 * Copyright Microsoft Corporation. Licensed under the Apache License 2.0 (see ../app/playwright/LICENSE).
 * Rewritten against the e2e public API: `page.waitForNavigation()` is `context.waitForURL` with the URL the
 * navigation lands on, and a `url` matcher is a RegExp.
 */

/*
 * Not ported:
 * - should work with both domcontentloaded and load: needs `waitForNavigation({ waitUntil })`.
 * - should work with commit: needs `waitForNavigation({ waitUntil: 'commit' })`.
 * - should work with clicking on links which do not commit navigation: needs an HTTPS server with a bad certificate.
 * - should work when subframe issues window.stop(): needs `frameattached` and `framenavigated` events.
 * - should work on frame: needs `frame.waitForNavigation`.
 * - should fail when frame detaches: needs `frame.waitForNavigation`.
 */

import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { content, CROSS, PREFIX } from './helpers.ts';

const EMPTY_PAGE = `${PREFIX}/empty.html`;

test.describe('page wait for navigation', { platforms: ['web'], tags: ['playwright'] }, () => {
  test('should work', async ({ context }) => {
    await context.goto(EMPTY_PAGE);
    await Promise.all([
      context.waitForURL('/grid.html'),
      context.evaluate('(url) => { window.location.href = url; }', `${PREFIX}/grid.html`),
    ]);
    expect(await context.url()).toContain('grid.html');
  });

  test('should respect timeout', async ({ context }) => {
    // e2e opens no page before the first goto, where Playwright starts on about:blank.
    await context.goto('/one-style.html');
    const promise = context.waitForURL('/frame.html', { timeout: 5000 });
    await context.goto(EMPTY_PAGE);
    const error = await promise.catch((caught: Error) => caught);
    expect((error as Error).message).toContain('/frame.html');
    expect((error as Error).message).toContain(EMPTY_PAGE);
  });

  test('should work with clicking on anchor links', async ({ screen, context }) => {
    await context.goto(EMPTY_PAGE);
    const page = content("<a href='#foobar'>foobar</a>");
    await context.goto(page);
    await Promise.all([
      context.waitForURL(`${page}#foobar`),
      screen.locator('a').tap(),
    ]);
    expect(await context.url()).toBe(`${PREFIX}${page}#foobar`);
  });

  test('should work with history.pushState()', async ({ screen, context }) => {
    await context.goto(EMPTY_PAGE);
    await context.goto(content(`
      <a onclick='javascript:pushState()'>SPA</a>
      <script>
        function pushState() { history.pushState({}, '', 'wow.html') }
      </script>
    `));
    await Promise.all([
      context.waitForURL('/wow.html'),
      screen.locator('a').tap(),
    ]);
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
    await Promise.all([
      context.waitForURL('/replaced.html'),
      screen.locator('a').tap(),
    ]);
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
    await Promise.all([
      context.waitForURL('/first.html'),
      screen.locator('a#back').tap(),
    ]);
    expect(await context.url()).toBe(`${PREFIX}/first.html`);
    await Promise.all([
      context.waitForURL('/second.html'),
      screen.locator('a#forward').tap(),
    ]);
    expect(await context.url()).toBe(`${PREFIX}/second.html`);
  });

  test('should work with url match', async ({ context }) => {
    // e2e opens no page before the first goto, where Playwright starts on about:blank.
    await context.goto(content('<p>blank</p>'));
    let response1 = false;
    const response1Promise = context.waitForURL(/one-style\.html/).then(() => (response1 = true));
    let response2 = false;
    const response2Promise = context.waitForURL(/\/frame.html/).then(() => (response2 = true));
    let response3 = false;
    const response3Promise = context.waitForURL(/[?&]foo=bar/).then(() => (response3 = true));
    expect(response1).toBe(false);
    expect(response2).toBe(false);
    expect(response3).toBe(false);
    await context.goto(EMPTY_PAGE);
    expect(response1).toBe(false);
    expect(response2).toBe(false);
    expect(response3).toBe(false);
    await context.goto('/frame.html');
    expect(response1).toBe(false);
    await response2Promise;
    expect(response2).toBe(true);
    expect(response3).toBe(false);
    await context.goto('/one-style.html');
    await response1Promise;
    expect(response1).toBe(true);
    expect(response2).toBe(true);
    expect(response3).toBe(false);
    await context.goto('/frame.html?foo=bar');
    await response3Promise;
    expect(response1).toBe(true);
    expect(response2).toBe(true);
    expect(response3).toBe(true);
    await context.goto('/empty.html');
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

  test('should work for cross-process navigations', async ({ context }) => {
    await context.goto(EMPTY_PAGE);
    const url = `${CROSS}/empty.html`;
    const waitPromise = context.waitForURL(url);
    const gotoPromise = context.goto(url, { waitUntil: 'domcontentloaded' });
    await waitPromise;
    expect(await context.url()).toBe(url);
    expect(await context.evaluate('document.location.href')).toBe(url);
    await gotoPromise;
  });
});

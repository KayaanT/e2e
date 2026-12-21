import { existsSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { firefox, webkit } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserName } from '../../src/index.ts';
import { startFixtureApp, type FixtureApp } from '../helpers/fixture-app.ts';
import { appAt, driverOf, call, focusOpened, openHandle, startWorker, type Driver, type AnySurface, type AnyWorker } from '../helpers/harness.ts';

const operation = () => call({ timeoutMs: 30_000 });

const NO_PAGE_BEFORE = { code: 'NOT_ACTIONABLE', message: 'the tab has no page to go back to' };
const NO_PAGE_AFTER = { code: 'NOT_ACTIONABLE', message: 'the tab has no page to go forward to' };

const browsers: readonly { name: BrowserName; installed: boolean }[] = [
  { name: 'chromium', installed: true },
  { name: 'firefox', installed: existsSync(firefox.executablePath()) },
  { name: 'webkit', installed: existsSync(webkit.executablePath()) },
];

describe.each(browsers)('history moves in $name', ({ name, installed }) => {
  let app: FixtureApp;
  let worker: AnyWorker;

  beforeAll(async () => {
    if (!installed) return;
    app = await startFixtureApp();
    ({ worker } = await startWorker({ browser: name }, { app: appAt(`${app.url}/`) }));
  });

  afterAll(async () => {
    try {
      await worker?.dispose({ signal: AbortSignal.timeout(30_000) });
    } finally {
      await app?.close();
    }
  });

  async function attempt(body: (browser: Driver, handle: AnySurface) => Promise<void>): Promise<void> {
    const opened = await openHandle(worker);
    try {
      await body(driverOf(opened.handle, [], { action: 30_000, test: 30_000 }), opened.handle);
    } finally {
      await opened.close();
    }
  }

  async function inPage(browser: Driver, script: string): Promise<void> {
    await browser.shown.evaluate(`(() => { ${script}; return null; })()`);
  }

  async function atFirstEntry(browser: Driver): Promise<string> {
    await browser.shown.navigate('/');
    if ((await browser.shown.evaluate(() => history.length)) > 1) await browser.shown.back();
    return browser.shown.url();
  }

  async function keepReplacingState(browser: Driver): Promise<void> {
    await inPage(browser, "setInterval(() => history.replaceState(history.state, ''), 16)");
  }

  describe('with no page to go to', () => {
    it.skipIf(!installed)('back on the first entry of a fresh tab fails and leaves the URL', async () => {
      await attempt(async (browser) => {
        const first = await atFirstEntry(browser);
        await expect(browser.shown.back()).rejects.toMatchObject(NO_PAGE_BEFORE);
        expect(await browser.shown.url()).toBe(first);
      });
    });

    it.skipIf(!installed)('screen.back on the first entry of a fresh tab fails and leaves the URL', async () => {
      await attempt(async (browser, handle) => {
        const first = await atFirstEntry(browser);
        await expect(handle.back(operation())).rejects.toMatchObject(NO_PAGE_BEFORE);
        expect(await browser.shown.url()).toBe(first);
      });
    });

    it.skipIf(!installed)('forward at the end of history after goto fails and leaves the URL', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await browser.shown.navigate('/form');
        await expect(browser.shown.forward()).rejects.toMatchObject(NO_PAGE_AFTER);
        expect(await browser.shown.url()).toBe(`${app.url}/form`);
      });
    });

    it.skipIf(!installed)('forward after pushState fails and leaves the pushed URL', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await inPage(browser, "history.pushState({}, '', '/next')");
        await expect(browser.shown.forward()).rejects.toMatchObject(NO_PAGE_AFTER);
        expect(await browser.shown.url()).toBe(`${app.url}/next`);
      });
    });

    it.skipIf(!installed)('back in a tab a target="_blank" link opened fails and leaves the URL', async () => {
      await attempt(async (browser, handle) => {
        await browser.shown.navigate('/');
        await focusOpened(handle, () => inPage(browser, "Object.assign(document.body.appendChild(document.createElement('a')), { href: '/form', target: '_blank' }).click()"));
        await expect(browser.shown.back()).rejects.toMatchObject(NO_PAGE_BEFORE);
        expect(await browser.shown.url()).toBe(`${app.url}/form`);
      });
    });

    it.skipIf(!installed)('back in a tab window.open(url) opened fails and leaves the URL', async () => {
      await attempt(async (browser, handle) => {
        await browser.shown.navigate('/');
        await focusOpened(handle, () => inPage(browser, "window.open('/form')"));
        await expect(browser.shown.back()).rejects.toMatchObject(NO_PAGE_BEFORE);
        expect(await browser.shown.url()).toBe(`${app.url}/form`);
      });
    });

    it.skipIf(name !== 'chromium')('on Chromium, forward fails every time while the page keeps calling replaceState', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await keepReplacingState(browser);
        for (let round = 0; round < 50; round += 1) {
          await expect(browser.shown.forward()).rejects.toMatchObject(NO_PAGE_AFTER);
        }
        expect(await browser.shown.url()).toBe(`${app.url}/`);
      });
    });

    it.skipIf(name !== 'chromium')('on Chromium, forward fails every time while the page keeps calling pushState', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await inPage(browser, "let count = 0; setInterval(() => history.pushState({}, '', `/pushed-${count += 1}`), 1)");
        for (let round = 0; round < 50; round += 1) {
          await expect(browser.shown.forward()).rejects.toMatchObject(NO_PAGE_AFTER);
        }
      });
    });
  });

  describe('to a page the tab has', () => {
    it.skipIf(name === 'firefox' || !installed)('back from the first page a fresh tab loads goes to the about:blank it started on', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await browser.shown.back();
        expect(await browser.shown.url()).toBe('about:blank');
        await browser.shown.forward();
        expect(await browser.shown.url()).toBe(`${app.url}/`);
      });
    });

    it.skipIf(!installed)('back and forward land on the previous and next document', async () => {
      await attempt(async (browser, handle) => {
        await browser.shown.navigate('/');
        await browser.shown.navigate('/form');
        await browser.shown.back();
        expect(await browser.shown.url()).toBe(`${app.url}/`);
        await browser.shown.forward();
        expect(await browser.shown.url()).toBe(`${app.url}/form`);
        await handle.back(operation());
        expect(await browser.shown.url()).toBe(`${app.url}/`);
      });
    });

    it.skipIf(!installed)('back and forward land on entries pushState added', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await inPage(browser, "history.pushState({}, '', '/next')");
        await browser.shown.back();
        expect(await browser.shown.url()).toBe(`${app.url}/`);
        await browser.shown.forward();
        expect(await browser.shown.url()).toBe(`${app.url}/next`);
      });
    });

    it.skipIf(!installed)('back and forward land on an entry pushState added at the same URL', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await inPage(browser, "history.pushState({ copy: true }, '', location.href)");
        await browser.shown.back();
        expect(await browser.shown.evaluate(() => history.state)).toBe(null);
        await browser.shown.forward();
        expect(await browser.shown.evaluate(() => history.state)).toEqual({ copy: true });
        expect(await browser.shown.url()).toBe(`${app.url}/`);
      });
    });

    it.skipIf(!installed)('back and forward land on fragment entries', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await inPage(browser, "location.hash = 'section'");
        await browser.shown.back();
        expect(await browser.shown.url()).toBe(`${app.url}/`);
        await browser.shown.forward();
        expect(await browser.shown.url()).toBe(`${app.url}/#section`);
      });
    });

    it.skipIf(!installed)('back lands on the page a redirect led to', async () => {
      await attempt(async (browser) => {
        app.redirects.set('/moved', '/form');
        await browser.shown.navigate('/moved');
        await browser.shown.navigate('/');
        await browser.shown.back();
        expect(await browser.shown.url()).toBe(`${app.url}/form`);
      });
    });

    it.skipIf(!installed)('back to an entry whose popstate handler redirects passes and ends on the redirect', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await inPage(browser, "history.pushState({}, '', '/next'); addEventListener('popstate', () => location.replace('/form'))");
        await browser.shown.back();
        await expect.poll(() => browser.shown.url()).toBe(`${app.url}/form`);
      });
    });

    it.skipIf(!installed)('back to an entry whose popstate handler pushes a new entry passes and ends on the pushed entry', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await inPage(browser, "history.pushState({}, '', '/next'); addEventListener('popstate', () => history.pushState({}, '', '#redirect'))");
        await browser.shown.back({ timeout: 5_000 });
        await expect.poll(() => browser.shown.url()).toBe(`${app.url}/#redirect`);
      });
    });

    it.skipIf(!installed)('back and forward between entries of one document pass every time while the page keeps calling replaceState', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await inPage(browser, "history.pushState({}, '', '/next')");
        await keepReplacingState(browser);
        for (let round = 0; round < 10; round += 1) {
          await browser.shown.back();
          await expect.poll(() => browser.shown.url()).toBe(`${app.url}/`);
          await browser.shown.forward();
          await expect.poll(() => browser.shown.url()).toBe(`${app.url}/next`);
        }
      });
    });

    it.skipIf(!installed)('back to another document that answers slowly passes while the page keeps calling replaceState', async () => {
      await attempt(async (browser) => {
        await browser.route('**/form', async (route) => {
          await setTimeout(80);
          await route.fulfill({ contentType: 'text/html', body: '<title>Slow form</title>' });
        });
        await browser.shown.navigate('/form');
        await browser.shown.navigate('/');
        await keepReplacingState(browser);
        await browser.shown.back();
        await expect.poll(() => browser.shown.title()).toBe('Slow form');
        expect(await browser.shown.url()).toBe(`${app.url}/form`);
      });
    });

    it.skipIf(!installed)('forward supersedes a pending slow navigation', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await browser.shown.navigate('/form');
        await browser.shown.back();
        let arrived!: () => void;
        const requested = new Promise<void>((resolve) => { arrived = resolve; });
        let release!: () => void;
        const released = new Promise<void>((resolve) => { release = resolve; });
        await browser.route('**/slow', async (route) => {
          arrived();
          await released;
          await route.continue().catch(() => undefined);
        });
        try {
          await inPage(browser, "location.href = '/slow'");
          await requested;
          const [result] = await Promise.allSettled([browser.shown.forward()]);
          const superseded = expect.objectContaining({ code: 'ENGINE_FAILURE' });
          expect(result).toMatchObject(name === 'chromium' ? { status: 'fulfilled' } : { status: 'rejected', reason: superseded });
          await expect.poll(() => browser.shown.url()).toBe(`${app.url}/form`);
        } finally {
          release();
        }
      });
    });

    it.skipIf(!installed)('back with a budget too small to finish fails with OPERATION_TIMEOUT', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await browser.shown.navigate('/form');
        await expect(browser.shown.back({ timeout: 1 })).rejects.toMatchObject({ code: 'OPERATION_TIMEOUT' });
      });
    });

    it.skipIf(!installed)('back reaches a pushState entry after an iframe navigation shifted joint history', async () => {
      await attempt(async (browser) => {
        await browser.shown.navigate('/');
        await inPage(
          browser,
          `return new Promise((resolve) => {
            const frame = document.createElement('iframe');
            frame.src = '/form';
            frame.addEventListener('load', () => {
              frame.addEventListener('load', () => resolve(true), { once: true });
              setTimeout(() => frame.contentWindow.location.assign('/login'), 0);
            }, { once: true });
            document.body.append(frame);
          })`,
        );
        await inPage(browser, "history.pushState(null, '', '#step-1'); history.pushState(null, '', '#step-2');");
        await browser.shown.back();
        expect(await browser.shown.url()).toBe(`${app.url}/#step-1`);
      });
    });
  });
});

import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EngineDisposeOptions } from '@e2e-dev/core/engine';
import { web } from '../../src/index.ts';
import { startFixtureApp, type FixtureApp } from '../helpers/fixture-app.ts';
import { closeRemoteChrome, launchRemoteChrome, type RemoteChrome } from '../helpers/cdp-host.ts';
import { appAt, driverOf, call, openHandle, startWorker } from '../helpers/harness.ts';

function cleanup(): EngineDisposeOptions {
  return { signal: AbortSignal.timeout(30_000) };
}

const operation = () => call({ timeoutMs: 30_000 });

describe('web engine over CDP', () => {
  let app: FixtureApp;
  let chrome: RemoteChrome;

  beforeAll(async () => {
    app = await startFixtureApp();
    chrome = await launchRemoteChrome(['--enable-features=MemoryConsumerModeOverrides:BackForwardCache/disabled']);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (chrome !== undefined) await closeRemoteChrome(chrome);
  });

  it('attaches to the remote, drives a context, and detaches on dispose without killing it', async () => {
    let resolved = 0;
    const engine = web({
      connect: {
        cdpEndpoint: () => {
          resolved += 1;
          return chrome.endpoint;
        },
      },
    });

    const { worker } = await startWorker(engine, { app: appAt(app.url) });
    expect(resolved).toBe(1);

    try {
      const { handle, close } = await openHandle(worker);
      await handle.navigate({ url: `${app.url}/` }, operation());
      const headings = await handle.locate({ kind: 'query', query: { kind: 'role', value: { kind: 'string', value: 'heading', exact: true } } },
        operation(),
      );
      expect(headings[0]?.name).toBe('Home');
      expect((await handle.observe({}, operation())).location).toBe(`${app.url}/`);
      await close();
    } finally {
      await worker.dispose(cleanup());
    }

    expect(chrome.proc.exitCode).toBeNull();
  }, 60_000);

  it('traverses same-document and cached history on the remote and refuses forward at the end', async () => {
    const { worker } = await startWorker(web({ connect: { cdpEndpoint: () => chrome.endpoint } }), { app: appAt(app.url) });
    try {
      const { handle, close } = await openHandle(worker);
      const browser = driverOf(handle, [], { action: 30_000, test: 30_000 });
      await browser.shown.navigate('/');
      await browser.shown.evaluate(() => {
        history.pushState({}, '', '/next');
        return null;
      });
      await handle.back(operation());
      expect(await browser.shown.url()).toBe(`${app.url}/`);
      await browser.shown.forward();
      expect(await browser.shown.url()).toBe(`${app.url}/next`);
      await expect(browser.shown.forward()).rejects.toMatchObject({ code: 'NOT_ACTIONABLE', message: 'the tab has no page to go forward to' });
      expect(await browser.shown.url()).toBe(`${app.url}/next`);

      await browser.shown.navigate('/form#section');
      await browser.shown.evaluate("window.marker = 'form'");
      await browser.shown.navigate('/login');
      await browser.shown.evaluate("window.marker = 'login'");
      await browser.shown.back();
      expect(await browser.shown.url()).toBe(`${app.url}/form#section`);
      expect(await browser.shown.evaluate('window.marker')).toBe('form');
      await browser.shown.forward();
      expect(await browser.shown.url()).toBe(`${app.url}/login`);
      expect(await browser.shown.evaluate('window.marker')).toBe('login');
      await close();
    } finally {
      await worker.dispose(cleanup());
    }
  }, 60_000);

  it('sizes the remote tab\'s window to the viewport, at launch and on each setViewport', async () => {
    const { worker } = await startWorker(web({ connect: { cdpEndpoint: () => chrome.endpoint } }), { app: appAt(app.url) });
    try {
      const { handle, close } = await openHandle(worker);
      const browser = driverOf(handle, [], { action: 30_000, test: 30_000 });
      await browser.shown.navigate('/');
      const sizes = 'JSON.stringify([innerWidth, innerHeight, outerWidth, outerHeight])';
      expect(await browser.shown.evaluate(sizes)).toBe('[1280,720,1280,720]');
      await browser.setViewport({ width: 1000, height: 700 });
      expect(await browser.shown.evaluate(sizes)).toBe('[1000,700,1000,700]');
      await close();
    } finally {
      await worker.dispose(cleanup());
    }
  }, 60_000);

  it('reacquires a dropped remote at the next context by resolving the endpoint again', async () => {
    let current = chrome;
    let resolved = 0;
    const engine = web({
      connect: {
        cdpEndpoint: () => {
          resolved += 1;
          return current.endpoint;
        },
      },
    });
    const { worker } = await startWorker(engine, { app: appAt(app.url) });
    try {
      const first = await openHandle(worker);
      await first.handle.navigate({ url: `${app.url}/` }, operation());
      const browser = driverOf(first.handle, [], { action: 10_000, test: 10_000 });
      const settled = (wait: Promise<unknown>) => wait.then(() => 'resolved', (cause: unknown) => (cause as { code?: unknown }).code);
      const waits = [settled(browser.waitForRequest('**/never')), settled(browser.waitForResponse('**/never'))];
      expect(resolved).toBe(1);

      await closeRemoteChrome(chrome);
      expect(existsSync(chrome.userDataDir)).toBe(false);
      expect(await Promise.all(waits)).toEqual(['ENGINE_FAILURE', 'ENGINE_FAILURE']);
      await first.close();
      const replacement = await launchRemoteChrome();
      current = replacement;
      chrome = replacement;

      const second = await openHandle(worker);
      expect(resolved).toBe(2);
      await second.handle.navigate({ url: `${app.url}/` }, operation());
      const headings = await second.handle.locate({ kind: 'query', query: { kind: 'role', value: { kind: 'string', value: 'heading', exact: true } } },
        operation(),
      );
      expect(headings[0]?.name).toBe('Home');
      await second.close();
    } finally {
      await worker.dispose(cleanup());
    }
  }, 90_000);

  it('never caches a browser that connects after the start was cancelled', async () => {
    let resolved = 0;
    const controller = new AbortController();
    const engine = web({
      connect: {
        cdpEndpoint: () => {
          resolved += 1;
          queueMicrotask(() => controller.abort());
          return chrome.endpoint;
        },
      },
    });
    await expect(startWorker(engine, { app: appAt(app.url), signal: controller.signal })).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(resolved).toBe(1);

    const { worker } = await startWorker(engine, { app: appAt(app.url) });
    try {
      expect(resolved).toBe(2);
    } finally {
      await worker.dispose(cleanup());
    }
    expect(chrome.proc.exitCode).toBeNull();
  }, 60_000);
});

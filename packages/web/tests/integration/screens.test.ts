/**
 * Screens in a real browser: every tab is addressable on its own. An
 * operation that names a tab (`OperationContext.screen`) reads and acts on
 * it in the background, the first tab stays `FIRST_SCREEN` whichever tab is
 * shown, and each tab keeps its own node references. Driven through the
 * engine hooks the harness calls.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FIRST_SCREEN,
  type EngineCleanupContext,
  type EngineFixtureContext,
  type EngineHandle,
  type EngineScreen,
  type EngineSnapshot,
  type LocatorExpression,
  type OperationContext,
  type SemanticNode,
} from '@e2e-dev/core/engine';
import { web, type Browser, type WebScreen } from '../../src/index.ts';
import { ignoreTrace, noSecrets } from '../helpers/secrets.ts';

const PAGES: Readonly<Record<string, string>> = {
  '/opener': `<!doctype html><title>Opener</title><h1>Opener</h1>
    <button onclick="window.open('/popup', '_blank')">Open window</button>
    <button id="count" onclick="this.dataset.taps = String(Number(this.dataset.taps ?? 0) + 1)">Count</button>
    <input aria-label="Note">
    <div style="height: 3000px"></div>`,
  '/popup': `<!doctype html><title>Popup</title><h1>Popup</h1>
    <button id="count" onclick="this.dataset.taps = String(Number(this.dataset.taps ?? 0) + 1)">Count</button>
    <input aria-label="Note">
    <a id="export" href="/export">Export</a>
    <div draggable="true" id="source" ondragstart="event.dataTransfer.setData('text/plain', 'moved')">Source</div>
    <div id="sink" ondragover="event.preventDefault()" ondrop="this.textContent = event.dataTransfer.getData('text/plain')" style="height: 40px">Sink</div>
    <div style="height: 3000px"></div>`,
  '/other': '<!doctype html><title>Other</title><h1>Other</h1>',
  // Its page stops answering once it has loaded.
  '/busy': '<!doctype html><title>Busy</title><h1>Busy</h1><script>addEventListener("load", () => setTimeout(() => { for (;;); }, 0))</script>',
};

const role = (value: string): LocatorExpression => ({ kind: 'query', query: { kind: 'role', value: { kind: 'string', value, exact: true } } });
const HEADING = role('heading');
const COUNT: LocatorExpression = { kind: 'selector', selector: '#count' };
const NOTE: LocatorExpression = { kind: 'selector', selector: 'input' };
const TAPS = "document.querySelector('#count').dataset.taps ?? '0'";

function cleanup(): EngineCleanupContext {
  return { signal: new AbortController().signal, timeoutMs: 30_000 };
}

/** An operation on the tab shown, or on the screen `screen` names. */
function operation(screen?: string): OperationContext {
  return { signal: new AbortController().signal, timeoutMs: 30_000, runId: 'run-screens', attemptId: 's1', origin: 'test', ...(screen === undefined ? {} : { screen }) };
}

function nodesOf(snapshot: EngineSnapshot): SemanticNode[] {
  const nodes: SemanticNode[] = [];
  const walk = (node: SemanticNode): void => {
    nodes.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(snapshot.root);
  return nodes;
}

describe('screens', () => {
  /** The answers to the requests for `/held`, each sent when it is called. */
  const held: (() => void)[] = [];
  let server: Server;
  let url: string;
  let artifactsDir: string;

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === '/export') {
        response.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="export.csv"' });
        response.end('a,b\n');
        return;
      }
      if (request.url === '/held') {
        held.push(() => {
          response.writeHead(200, { 'content-type': 'text/html' });
          response.end(PAGES['/other']);
        });
        return;
      }
      const page = PAGES[request.url ?? ''];
      response.writeHead(page === undefined ? 404 : 200, { 'content-type': 'text/html' });
      response.end(page ?? '');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    artifactsDir = mkdtempSync(path.join(tmpdir(), 'e2e-screens-'));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(artifactsDir, { recursive: true, force: true });
  });

  /** The fixture context the harness gives a factory, with every operation naming `screen`. */
  function fixtureContext(screen?: string): EngineFixtureContext {
    return {
      operation: () => operation(screen),
      app: { resolveUrl: (target: string) => new URL(target, url).href },
      timeouts: { test: 30_000, action: 30_000, assertion: 5_000 },
      expectable: (target: object) => target,
      fixture: (_name: string, target: object) => target,
      attachArtifact: () => undefined,
      attachViewport: () => undefined,
      // The harness mints a locator bound to the screen; the expression is enough to locate with here.
      locator: (expression: LocatorExpression) => expression,
    } as unknown as EngineFixtureContext;
  }

  interface Attempt {
    readonly engine: EngineHandle;
    readonly browser: Browser;
    /** The members of the screen `screen` names, as the harness copies them onto it. */
    readonly members: (screen: string) => Pick<WebScreen, 'url' | 'goto' | 'evaluate'> & { locator(selector: string): LocatorExpression };
    /** The screens the trace was told an action left. */
    readonly traced: EngineSnapshot[];
    /** Where the trace was told the app went. */
    readonly went: string[];
  }

  /** Runs `body` on one engine in a running attempt opened at `/opener`. */
  async function withAttempt(body: (attempt: Attempt) => Promise<void>): Promise<void> {
    const engine = web({});
    const traced: EngineSnapshot[] = [];
    const went: string[] = [];
    await engine.init!({
      runId: 'run-screens', targetName: 'web', projectRoot: process.cwd(),
      app: { site: '127.0.0.1' }, env: {}, headed: false,
      workerSlot: 0, log: () => undefined, signal: new AbortController().signal,
    });
    await engine.startAttempt!({
      attemptId: 's1', artifactsDir, signal: new AbortController().signal, resolveSecret: noSecrets,
      ...ignoreTrace, screen: (snapshot) => { traced.push(snapshot); }, navigation: (line) => { went.push(line); },
    });
    try {
      await engine.session!.open!(`${url}/opener`, operation(FIRST_SCREEN));
      await body({
        engine,
        traced,
        went,
        browser: engine.fixtures!['browser']!(fixtureContext()) as Browser,
        members: (screen) => engine.members!.screen!(fixtureContext(screen)) as ReturnType<Attempt['members']>,
      });
    } finally {
      await engine.endAttempt!(cleanup());
      await engine.dispose!(cleanup());
    }
  }

  const list = (engine: EngineHandle): Promise<readonly EngineScreen[]> => engine.screens!.list(operation());

  /** Taps the one node `expression` matches on the screen `screen` names, or on the tab shown. */
  async function tap(engine: EngineHandle, expression: LocatorExpression, screen?: string): Promise<void> {
    const [node] = await engine.locate!(expression, operation(screen));
    await engine.perform!(node!.ref, { kind: 'tap' }, operation(screen));
  }

  /** Opens the popup from the first tab, in the background, and returns its screen. */
  async function openPopup(engine: EngineHandle): Promise<EngineScreen> {
    await tap(engine, { kind: 'selector', selector: 'button[onclick*="window.open"]' }, FIRST_SCREEN);
    let popup: EngineScreen | undefined;
    await expect.poll(async () => {
      popup = (await list(engine)).find((screen) => screen.title === 'Popup');
      return popup;
    }, { timeout: 10_000 }).toBeDefined();
    return popup!;
  }

  it('lists the tabs in opening order, with the one shown and the first', async () => {
    await withAttempt(async ({ engine }) => {
      const [first] = await list(engine);
      expect(await list(engine)).toEqual([{ id: first!.id, title: 'Opener', location: `${url}/opener`, active: true, first: true }]);
      const popup = await openPopup(engine);
      expect(await list(engine)).toEqual([
        { id: first!.id, title: 'Opener', location: `${url}/opener`, active: true, first: true },
        { id: popup.id, title: 'Popup', location: `${url}/popup`, active: false, first: false },
      ]);
      expect(popup.id).not.toBe(first!.id);
    });
  });

  it('an operation naming the first screen keeps reading the first tab after a popup became the active one', async () => {
    await withAttempt(async ({ engine }) => {
      const popup = await openPopup(engine);
      await engine.screens!.activate(popup.id, operation());
      expect((await list(engine)).map((screen) => screen.active)).toEqual([false, true]);
      expect((await engine.observe!(operation())).location).toBe(`${url}/popup`);
      const first = await engine.observe!(operation(FIRST_SCREEN));
      expect(first.location).toBe(`${url}/opener`);
      expect(first.tabs).toEqual({ count: 2, active: 0 });
      expect((await engine.locate!(HEADING, operation(FIRST_SCREEN))).map((node) => node.name)).toEqual(['Opener']);
      await tap(engine, COUNT, FIRST_SCREEN);
      expect((await list(engine)).map((screen) => screen.active)).toEqual([false, true]);
    });
  });

  it('a named popup is read and acted on in the background, and the trace is told its screen', async () => {
    await withAttempt(async ({ engine, members, traced }) => {
      const popup = await openPopup(engine);
      const on = operation(popup.id);
      const observed = await engine.observe!(on);
      expect(observed.location).toBe(`${url}/popup`);
      expect(observed.tabs).toEqual({ count: 2, active: 1 });
      const count = nodesOf(observed).find((node) => node.name === 'Count')!;
      traced.length = 0;
      await engine.perform!(count.ref, { kind: 'tap' }, on);
      expect(traced.at(-1)?.location).toBe(`${url}/popup`);
      expect(await members(popup.id).evaluate(TAPS)).toBe('1');
      expect(await members(FIRST_SCREEN).evaluate(TAPS)).toBe('0');

      await tap(engine, NOTE, popup.id);
      await engine.keyboard!.type('in the popup', { replace: false }, on);
      await engine.keyboard!.press('!', on);
      expect(await members(popup.id).evaluate("document.querySelector('input').value")).toBe('in the popup!');
      expect(await members(FIRST_SCREEN).evaluate("document.querySelector('input').value")).toBe('');

      await engine.performAt!({ x: 5, y: 5 }, { kind: 'tap' }, on);
      await engine.perform!(observed.root.ref, { kind: 'swipe', direction: 'down' }, on);
      await expect.poll(() => members(popup.id).evaluate('window.scrollY > 0')).toBe(true);
      expect(await members(FIRST_SCREEN).evaluate('window.scrollY')).toBe(0);

      const [source] = await engine.locate!({ kind: 'selector', selector: '#source' }, on);
      const [sink] = await engine.locate!({ kind: 'selector', selector: '#sink' }, on);
      await engine.perform!(source!.ref, { kind: 'dragTo', target: sink!.ref }, on);
      expect(await members(popup.id).evaluate("document.querySelector('#sink').textContent")).toBe('moved');
      expect(await engine.readStyle!(count.ref, ['display'], on)).toEqual({ display: 'inline-block' });
      // The drag scrolled its target into view.
      expect((await engine.viewportIntersection!(sink!.ref, on)).intersects).toBe(true);

      const shot = await engine.artifacts!.screenshot('popup', on);
      expect(existsSync(path.join(artifactsDir, shot))).toBe(true);

      await engine.session!.open!(`${url}/other`, on);
      expect((await engine.observe!(on)).location).toBe(`${url}/other`);
      await engine.session!.back!(on);
      expect((await engine.observe!(on)).location).toBe(`${url}/popup`);

      expect((await list(engine)).map((screen) => screen.active)).toEqual([true, false]);
      expect((await engine.observe!(operation())).location).toBe(`${url}/opener`);
    });
  });

  it('locates and acts on two tabs in turn, each with its own references', async () => {
    await withAttempt(async ({ engine, members }) => {
      const popup = await openPopup(engine);
      const first = operation(FIRST_SCREEN);
      const second = operation(popup.id);
      const [onFirst] = await engine.locate!(COUNT, first);
      const [onSecond] = await engine.locate!(COUNT, second);
      const seenFirst = nodesOf(await engine.observe!(first)).find((node) => node.name === 'Count')!;
      const seenSecond = nodesOf(await engine.observe!(second)).find((node) => node.name === 'Count')!;
      // The agent and the `browser` fixture name no screen: the tab shown, here the first.
      const [onShown] = await engine.locate!(COUNT, operation());
      expect(new Set([onFirst!.ref.id, onSecond!.ref.id, seenFirst.ref.id, seenSecond.ref.id, onShown!.ref.id]).size).toBe(5);

      for (let round = 0; round < 3; round += 1) {
        await engine.perform!(onFirst!.ref, { kind: 'tap' }, first);
        await engine.perform!(onSecond!.ref, { kind: 'tap' }, second);
        await engine.perform!(seenSecond.ref, { kind: 'tap' }, second);
        await engine.perform!(seenFirst.ref, { kind: 'tap' }, first);
        await engine.perform!(onShown!.ref, { kind: 'tap' }, operation());
        expect((await engine.locate!(HEADING, second)).map((node) => node.name)).toEqual(['Popup']);
        expect((await engine.locate!(HEADING, first)).map((node) => node.name)).toEqual(['Opener']);
      }
      expect(await members(FIRST_SCREEN).evaluate(TAPS)).toBe('9');
      expect(await members(popup.id).evaluate(TAPS)).toBe('6');

      // Showing the popup leaves both tabs' references as they were.
      await engine.screens!.activate(popup.id, operation());
      await engine.perform!(onFirst!.ref, { kind: 'tap' }, first);
      await engine.perform!(onSecond!.ref, { kind: 'tap' }, operation());
      expect(await members(FIRST_SCREEN).evaluate(TAPS)).toBe('10');
      expect(await members(popup.id).evaluate(TAPS)).toBe('7');
    });
  });

  it('observations of two tabs at once each publish their own tree', async () => {
    await withAttempt(async ({ engine }) => {
      const popup = await openPopup(engine);
      const snapshots = await Promise.all([
        engine.observe!(operation(FIRST_SCREEN)),
        engine.observe!(operation(popup.id)),
        engine.observe!(operation()),
        engine.observe!(operation(popup.id)),
      ]);
      expect(snapshots.map((snapshot) => snapshot.location)).toEqual([`${url}/opener`, `${url}/popup`, `${url}/opener`, `${url}/popup`]);
      const latestOf = (snapshot: EngineSnapshot): SemanticNode => nodesOf(snapshot).find((node) => node.name === 'Count')!;
      await engine.perform!(latestOf(snapshots[2]!).ref, { kind: 'tap' }, operation(FIRST_SCREEN));
      await engine.perform!(latestOf(snapshots[3]!).ref, { kind: 'tap' }, operation(popup.id));
    });
  });

  it('refuses a reference from one tab in an operation that names another', async () => {
    await withAttempt(async ({ engine, members }) => {
      const popup = await openPopup(engine);
      const [onFirst] = await engine.locate!(COUNT, operation(FIRST_SCREEN));
      const seenSecond = nodesOf(await engine.observe!(operation(popup.id))).find((node) => node.name === 'Count')!;
      await expect(engine.perform!(onFirst!.ref, { kind: 'tap' }, operation(popup.id))).rejects.toMatchObject({ code: 'NODE_STALE' });
      await expect(engine.perform!(seenSecond.ref, { kind: 'tap' }, operation(FIRST_SCREEN))).rejects.toMatchObject({ code: 'NODE_STALE' });
      // No screen named is the tab shown, the first one here.
      await expect(engine.perform!(seenSecond.ref, { kind: 'tap' }, operation())).rejects.toMatchObject({ code: 'NODE_STALE' });
      await expect(engine.readStyle!(seenSecond.ref, ['display'], operation(FIRST_SCREEN))).rejects.toMatchObject({ code: 'NODE_STALE' });
      expect(await members(FIRST_SCREEN).evaluate(TAPS)).toBe('0');
      expect(await members(popup.id).evaluate(TAPS)).toBe('0');
    });
  });

  it('a named tab that has closed fails the call, and its references are stale on the tab shown', async () => {
    await withAttempt(async ({ engine, members }) => {
      const popup = await openPopup(engine);
      const on = operation(popup.id);
      const [count] = await engine.locate!(COUNT, on);
      await engine.screens!.close(popup.id, operation());
      expect((await list(engine)).map((screen) => screen.title)).toEqual(['Opener']);
      const closed = { code: 'ACTION_FAILED', message: 'the screen has closed; context.screens() lists the open ones' };
      await expect(engine.observe!(on)).rejects.toMatchObject(closed);
      await expect(engine.locate!(HEADING, on)).rejects.toMatchObject(closed);
      await expect(engine.perform!(count!.ref, { kind: 'tap' }, on)).rejects.toMatchObject(closed);
      await expect(engine.keyboard!.press('a', on)).rejects.toMatchObject(closed);
      await expect(engine.session!.open!(`${url}/other`, on)).rejects.toMatchObject(closed);
      await expect(engine.artifacts!.screenshot('closed', on)).rejects.toMatchObject(closed);
      await expect(members(popup.id).url()).rejects.toMatchObject(closed);
      await expect(engine.screens!.activate(popup.id, operation())).rejects.toMatchObject(closed);
      await expect(engine.screens!.close(popup.id, operation())).rejects.toMatchObject(closed);
      await expect(engine.perform!(count!.ref, { kind: 'tap' }, operation())).rejects.toMatchObject({ code: 'NODE_STALE' });
    });
  });

  it('the first screen stays closed while another tab is open, and the next tab of an empty session is the first', async () => {
    await withAttempt(async ({ engine }) => {
      const popup = await openPopup(engine);
      const [opener] = await list(engine);
      await engine.screens!.close(FIRST_SCREEN, operation());
      expect(await list(engine)).toEqual([{ id: popup.id, title: 'Popup', location: `${url}/popup`, active: true, first: false }]);
      const closed = { code: 'ACTION_FAILED', message: 'the first screen, the one `screen` stays on, has closed; context.screens() lists the open ones' };
      await expect(engine.observe!(operation(FIRST_SCREEN))).rejects.toMatchObject(closed);
      await expect(engine.session!.open!(`${url}/other`, operation(FIRST_SCREEN))).rejects.toMatchObject(closed);
      expect((await engine.observe!(operation())).location).toBe(`${url}/popup`);

      // Closing the last tab is allowed here; the session then has no screen.
      await engine.screens!.close(popup.id, operation());
      expect(await list(engine)).toEqual([]);
      await engine.session!.open!(`${url}/other`, operation(FIRST_SCREEN));
      const [reopened] = await list(engine);
      expect(reopened).toMatchObject({ title: 'Other', active: true, first: true });
      expect([opener!.id, popup.id]).not.toContain(reopened!.id);
      expect((await engine.observe!(operation(FIRST_SCREEN))).location).toBe(`${url}/other`);
    });
  });

  it('the browser hears a response, a request, and a download from a tab that is not the active one', async () => {
    await withAttempt(async ({ engine, browser, members }) => {
      const popup = await openPopup(engine);
      await engine.screens!.activate(popup.id, operation());
      // The popup is the active tab; `screen` stays on the first one, where the request is made.
      const [response, request] = await Promise.all([
        browser.waitForResponse('**/other', { timeout: 10_000 }),
        browser.waitForRequest((candidate) => candidate.url.endsWith('/other'), { timeout: 10_000 }),
        members(FIRST_SCREEN).evaluate("fetch('/other').then((answer) => answer.status)"),
      ]);
      expect(response).toMatchObject({ url: `${url}/other`, status: 200 });
      expect(await response.text()).toContain('Other');
      expect(request).toMatchObject({ url: `${url}/other`, method: 'GET' });

      await engine.screens!.activate(FIRST_SCREEN, operation());
      const download = await browser.waitForDownload(() => tap(engine, { kind: 'selector', selector: '#export' }, popup.id), { timeout: 10_000 });
      expect(download.suggestedFilename).toBe('export.csv');
      expect(existsSync(download.absolutePath)).toBe(true);
    });
  });

  it('the trace leaves a navigation the engine made in a background tab to its step, and tells one the app made there', async () => {
    await withAttempt(async ({ engine, members, went }) => {
      const popup = await openPopup(engine);
      await members(popup.id).goto('/other');
      await members(popup.id).evaluate("setTimeout(() => { location.href = '/popup'; }, 0)");
      await expect.poll(() => [...went], { timeout: 10_000 }).toContain(`a background tab navigated to ${url}/popup`);
      expect(went.filter((line) => line.endsWith('/other'))).toEqual([]);
    });
  });

  it('a navigation of the tab shown stays that tab\'s when another tab is shown while it runs', async () => {
    await withAttempt(async ({ engine, browser, went }) => {
      const popup = await openPopup(engine);
      const going = browser.goto('/held');
      await expect.poll(() => held.length, { timeout: 10_000 }).toBe(1);
      await engine.screens!.activate(popup.id, operation());
      held.pop()!();
      await going;
      expect((await engine.observe!(operation(FIRST_SCREEN))).location).toBe(`${url}/held`);
      // The step that navigated tells where it went: the app log has no line of a background tab for it.
      expect(went.filter((line) => line.endsWith('/held'))).toEqual([]);
    });
  });

  it('a route that aborts a navigation after another tab is shown is still the cause it fails with', async () => {
    await withAttempt(async ({ engine, browser }) => {
      const popup = await openPopup(engine);
      await browser.route('**/aborted', async (route) => {
        await engine.screens!.activate(popup.id, operation());
        await route.abort();
      });
      await expect(browser.goto('/aborted')).rejects.toMatchObject({
        code: 'ACTION_FAILED',
        message: expect.stringContaining(`navigation failed: a route aborted the request for ${url}/aborted`),
      });
    });
  });

  it('screens.open gives a blank tab that is neither the active one nor the first', async () => {
    await withAttempt(async ({ engine, members }) => {
      const opened = await engine.screens!.open!(operation());
      expect(opened).toMatchObject({ title: '', location: 'about:blank', active: false, first: false });
      expect((await list(engine)).map(({ active, first }) => ({ active, first }))).toEqual([{ active: true, first: true }, { active: false, first: false }]);
      expect((await engine.observe!(operation())).location).toBe(`${url}/opener`);
      await members(opened.id).goto('/other');
      expect(await members(opened.id).url()).toBe(`${url}/other`);
      expect((await list(engine)).map((screen) => screen.active)).toEqual([true, false]);
    });
  });

  it('screens.open with no tab open opens the first tab before it, so two calls give two tabs and neither is the first', async () => {
    await withAttempt(async ({ engine }) => {
      await engine.screens!.close(FIRST_SCREEN, operation());
      expect(await list(engine)).toEqual([]);
      const [one, two] = await Promise.all([engine.screens!.open!(operation()), engine.screens!.open!(operation())]);
      expect(one.id).not.toBe(two.id);
      expect([one, two].map(({ active, first }) => ({ active, first }))).toEqual([{ active: false, first: false }, { active: false, first: false }]);
      expect((await list(engine)).map(({ active, first }) => ({ active, first }))).toEqual([{ active: true, first: true }, { active: false, first: false }, { active: false, first: false }]);
    });
  });

  it('lists a tab too busy to say its title with an empty one, holding no other tab back', async () => {
    await withAttempt(async ({ engine, members }) => {
      const opened = await engine.screens!.open!(operation());
      await members(opened.id).goto('/busy');
      const listed = await engine.screens!.list({ ...operation(), timeoutMs: 10_000 });
      expect(listed.map(({ title, location }) => ({ title, location }))).toEqual([{ title: 'Opener', location: `${url}/opener` }, { title: '', location: `${url}/busy` }]);
    });
  });

  it('activate shows a tab to the calls that name none, and close hands the screen back', async () => {
    await withAttempt(async ({ engine, browser }) => {
      const popup = await openPopup(engine);
      await engine.screens!.activate(popup.id, operation());
      expect(await browser.url()).toBe(`${url}/popup`);
      expect(browser.tabs().map((tab) => tab.isActive())).toEqual([false, true]);
      await engine.screens!.activate(FIRST_SCREEN, operation());
      expect(await browser.url()).toBe(`${url}/opener`);
      await engine.screens!.activate(popup.id, operation());
      await engine.screens!.close(popup.id, operation());
      expect(await browser.url()).toBe(`${url}/opener`);
      expect(await list(engine)).toMatchObject([{ title: 'Opener', active: true, first: true }]);
    });
  });

  it('each screen has url, goto, evaluate, and locator on its own tab, in the background', async () => {
    await withAttempt(async ({ engine, browser, members }) => {
      const popup = await openPopup(engine);
      const screen = members(popup.id);
      expect(await screen.url()).toBe(`${url}/popup`);
      expect(await screen.evaluate('document.title')).toBe('Popup');
      expect(await screen.evaluate((suffix: string) => document.title + suffix, '!')).toBe('Popup!');
      expect(screen.locator('#count')).toEqual(COUNT);
      expect((await engine.locate!(screen.locator('h1'), operation(popup.id))).map((node) => node.name)).toEqual(['Popup']);
      expect(() => screen.locator('')).toThrow(/screen\.locator\(\) requires a nonempty selector/);

      await screen.goto('/other', { waitUntil: 'domcontentloaded' });
      expect(await screen.url()).toBe(`${url}/other`);
      expect(await members(FIRST_SCREEN).url()).toBe(`${url}/opener`);
      expect(await browser.url()).toBe(`${url}/opener`);
      expect((await list(engine)).map((each) => each.active)).toEqual([true, false]);

      // The first screen's members stay on the first tab once the popup is the active one.
      await engine.screens!.activate(popup.id, operation());
      expect(await members(FIRST_SCREEN).evaluate('document.title')).toBe('Opener');
      expect(await browser.evaluate('document.title')).toBe('Other');
    });
  });

  it('a viewport a test asked for reaches a background tab when a call names it', async () => {
    await withAttempt(async ({ engine, browser, members }) => {
      const popup = await openPopup(engine);
      await browser.setViewport({ width: 640, height: 480 });
      expect(await members(popup.id).evaluate('window.innerWidth')).toBe(640);
      await engine.session!.resize!({ width: 500, height: 400 }, operation(popup.id));
      expect(await members(popup.id).evaluate('window.innerWidth')).toBe(500);
      expect(await members(FIRST_SCREEN).evaluate('window.innerWidth')).toBe(500);
    });
  });

  it('sends no key to a background tab whose setup outlasted the call', async () => {
    await withAttempt(async ({ engine, browser, members }) => {
      const popup = await openPopup(engine);
      await tap(engine, NOTE, popup.id);
      await engine.observe!(operation(popup.id));
      // The popup's page stops answering for a while, which holds the setup a new viewport asks of it.
      await members(popup.id).evaluate('setTimeout(() => { for (const end = Date.now() + 1_500; Date.now() < end;); }, 50)');
      await browser.setViewport({ width: 640, height: 480 });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await expect(engine.keyboard!.press('a', { ...operation(popup.id), timeoutMs: 300 })).rejects.toThrow(/timed out/);
      // The setup ends once the page answers again: the key of the call that failed must not follow it.
      await expect.poll(() => members(popup.id).evaluate('window.innerWidth'), { timeout: 10_000 }).toBe(640);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await members(popup.id).evaluate("document.querySelector('input').value")).toBe('');
    });
  });

  it('navigates no background tab whose setup outlasted the call', async () => {
    await withAttempt(async ({ engine, browser, members }) => {
      const popup = await openPopup(engine);
      await members(popup.id).evaluate('setTimeout(() => { for (const end = Date.now() + 1_500; Date.now() < end;); }, 50)');
      await browser.setViewport({ width: 640, height: 480 });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await expect(engine.session!.open!(`${url}/other`, { ...operation(popup.id), timeoutMs: 300 })).rejects.toThrow(/timed out/);
      await expect.poll(() => members(popup.id).evaluate('window.innerWidth'), { timeout: 10_000 }).toBe(640);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await members(popup.id).url()).toBe(`${url}/popup`);
    });
  });

  it('the first screen after a restart is the new first tab', async () => {
    await withAttempt(async ({ engine }) => {
      const popup = await openPopup(engine);
      const [before] = await list(engine);
      const [heading] = await engine.locate!(HEADING, operation(FIRST_SCREEN));
      await engine.session!.restart!(operation());
      const after = await list(engine);
      expect(after).toMatchObject([{ active: true, first: true, location: 'about:blank' }]);
      expect([before!.id, popup.id]).not.toContain(after[0]!.id);
      await engine.session!.open!(`${url}/other`, operation(FIRST_SCREEN));
      expect((await engine.observe!(operation(FIRST_SCREEN))).location).toBe(`${url}/other`);
      expect((await engine.locate!(HEADING, operation(after[0]!.id))).map((node) => node.name)).toEqual(['Other']);
      await expect(engine.perform!(heading!.ref, { kind: 'tap' }, operation(FIRST_SCREEN))).rejects.toMatchObject({ code: 'NODE_STALE' });
      await expect(engine.observe!(operation(popup.id))).rejects.toMatchObject({ code: 'ACTION_FAILED' });
    });
  });
});

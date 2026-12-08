/**
 * The app's windows as screens: a real app with three windows, driven
 * through the engine as the harness drives it, with operations that name a
 * window (`OperationContext.screen`) and ones that name none.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FIRST_SCREEN } from '@e2e-dev/core/engine';
import type { EngineAttemptContext, EngineFixtureContext, EngineScreen, EngineSnapshot, LocatorExpression, OperationContext, SemanticNode } from '@e2e-dev/core/engine';
import { AppProcess } from '../../src/app-process.ts';
import { DevTools } from '../../src/devtools.ts';
import { DialogRouter } from '../../src/dialogs.ts';
import { electron, type ElectronEngine } from '../../src/engine.ts';
import { resolveOptions } from '../../src/options.ts';
import type { PageTarget } from '../../src/page.ts';
import type { ElectronScreenMembers } from '../../src/screen-members.ts';
import { ElectronSurface } from '../../src/surface.ts';
import { screenId, Windows } from '../../src/windows.ts';
import { electronBinary } from './electron-binary.ts';

const TITLES = ['First', 'Second', 'Third'] as const;

/** A page per window: a heading that names it, a button that counts its taps, a field, and room to scroll. */
function pageOf(title: string): string {
  return `<title>${title}</title><h1>${title}</h1><button onclick="globalThis.taps = (globalThis.taps ?? 0) + 1">Tap</button><input aria-label="Note" class="note" /><div style="height: 3000px"></div>`;
}

const MAIN = `const { app, BrowserWindow } = require('electron');
app.on('window-all-closed', () => undefined);
app.whenReady().then(async () => {
  for (const html of ${JSON.stringify(TITLES.map(pageOf))}) await new BrowserWindow({ show: false, width: 500, height: 400 }).loadURL('data:text/html,' + encodeURIComponent(html));
});
`;

interface Running {
  readonly engine: ElectronEngine;
  /** The screens the trace was handed, by their location. */
  readonly traced: EngineSnapshot[];
  /** An operation that names `screen`, or none. */
  operation(screen?: string): OperationContext;
  /** The open windows once there are `count` of them. */
  screens(count: number): Promise<readonly EngineScreen[]>;
  /** What the engine adds to the screen `screen` names, over a context whose locators are their expressions. */
  members(screen: string): ElectronScreenMembers;
  find(role: string, screen?: string): Promise<SemanticNode>;
}

const engines: ElectronEngine[] = [];
const apps: AppProcess[] = [];
const directories: string[] = [];

function appDirectory(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'e2e-electron-screens-'));
  directories.push(directory);
  writeFileSync(path.join(directory, 'main.js'), MAIN);
  writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: 'screens-test', main: 'main.js' }));
  return directory;
}

function role(value: string): LocatorExpression {
  return { kind: 'query', query: { kind: 'role', value: { kind: 'string', value, exact: true } } };
}

async function launchApp(): Promise<Running> {
  const directory = appDirectory();
  const engine = electron({ executablePath: electronBinary() });
  engines.push(engine);
  const signal = new AbortController().signal;
  const traced: EngineSnapshot[] = [];
  const operation = (screen?: string): OperationContext => ({ signal, timeoutMs: 10_000, runId: 'run', attemptId: 'attempt', origin: 'test', ...(screen === undefined ? {} : { screen }) });
  await engine.init?.({ runId: 'run', targetName: 'desktop', projectRoot: directory, app: { appPath: '.' }, env: process.env, headed: false, workerSlot: 0, signal, log: () => undefined });
  const attempt = { attemptId: 'attempt', artifactsDir: path.join(directory, 'artifacts'), signal, appLog: () => undefined, navigation: () => undefined, environment: () => undefined, screen: (snapshot: EngineSnapshot) => void traced.push(snapshot) };
  await engine.startAttempt?.(attempt as unknown as EngineAttemptContext);
  await engine.session!.restart!({ ...operation(), timeoutMs: 20_000 });
  const screens = async (count: number): Promise<readonly EngineScreen[]> => {
    await expect.poll(async () => (await engine.screens!.list(operation())).length, { timeout: 10_000 }).toBe(count);
    return await engine.screens!.list(operation());
  };
  const members = (screen: string): ElectronScreenMembers => {
    const context = {
      signal,
      timeouts: { test: 30_000, action: 10_000, assertion: 10_000 },
      operation: () => operation(screen),
      fixture: <T extends object>(_name: string, surface: T): T => surface,
      locator: (expression: LocatorExpression) => expression,
    } as unknown as EngineFixtureContext;
    return engine.members!.screen!(context) as ElectronScreenMembers;
  };
  const find = async (value: string, screen?: string): Promise<SemanticNode> => {
    const [node] = await engine.locate!(role(value), operation(screen));
    if (node === undefined) throw new Error(`no ${value} in the window`);
    return node;
  };
  return { engine, traced, operation, screens, members, find };
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.quit({ timeoutMs: 1000 }, 1000);
  for (const engine of engines.splice(0)) await engine.dispose?.({ signal: new AbortController().signal, timeoutMs: 2000 });
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('screens', () => {
  it('lists the open windows in the order they opened, with the first and the active one', async () => {
    const { engine, operation, screens } = await launchApp();
    const listed = await screens(3);
    expect(listed.map(({ title, active, first }) => ({ title, active, first }))).toEqual([
      { title: 'First', active: true, first: true },
      { title: 'Second', active: false, first: false },
      { title: 'Third', active: false, first: false },
    ]);
    expect(new Set(listed.map(({ id }) => id)).size).toBe(3);
    expect(listed.every(({ id }) => id !== FIRST_SCREEN && id !== '')).toBe(true);
    expect(listed[1]!.location).toMatch(/^data:text\/html,/);

    await engine.screens!.activate(listed[2]!.id, operation());
    expect((await screens(3)).map(({ active, first }) => [active, first])).toEqual([[false, true], [false, false], [true, false]]);
    // FIRST_SCREEN is an id too.
    await engine.screens!.activate(FIRST_SCREEN, operation());
    expect((await screens(3)).map(({ active }) => active)).toEqual([true, false, false]);

    await engine.screens!.close(listed[1]!.id, operation());
    const left = await screens(2);
    expect(left.map(({ id, title }) => [id, title])).toEqual([[listed[0]!.id, 'First'], [listed[2]!.id, 'Third']]);
    await expect(engine.screens!.activate(listed[1]!.id, operation())).rejects.toMatchObject({ code: 'ACTION_FAILED' });
    await expect(engine.screens!.close(listed[1]!.id, operation())).rejects.toMatchObject({ code: 'ACTION_FAILED' });
    await expect(engine.screens!.activate('no-such-window', operation())).rejects.toMatchObject({ code: 'ACTION_FAILED' });
  });

  it('keeps FIRST_SCREEN on the first window after another is shown, and a call that names none on the shown one', async () => {
    const { engine, operation, screens, find } = await launchApp();
    const [first, second] = await screens(3);
    await engine.screens!.activate(second!.id, operation());
    expect((await find('heading')).name).toBe('Second');
    expect((await find('heading', FIRST_SCREEN)).name).toBe('First');
    expect((await find('heading', first!.id)).name).toBe('First');
    const shown = await engine.observe!(operation());
    expect(shown.tabs).toEqual({ count: 3, active: 1 });
    const pinned = await engine.observe!(operation(FIRST_SCREEN));
    expect(pinned.tabs).toEqual({ count: 3, active: 0 });
    expect(pinned.location).toBe(first!.location);
    // A ref the first window gave is the first window's, whatever is shown: acted on there with the screen named.
    await engine.perform!((await find('button', FIRST_SCREEN)).ref, { kind: 'tap' }, operation(FIRST_SCREEN));
    await expect(engine.perform!((await find('button', FIRST_SCREEN)).ref, { kind: 'tap' }, operation())).rejects.toMatchObject({ code: 'NODE_STALE', message: expect.stringMatching(/not shown now/) });
  });

  it('reads and drives a named background window without showing it', async () => {
    const { engine, traced, operation, screens, members, find } = await launchApp();
    const [first, second, third] = await screens(3);
    const inSecond = members(second!.id);
    const inFirst = members(first!.id);

    const button = await find('button', second!.id);
    await engine.perform!(button.ref, { kind: 'tap' }, operation(second!.id));
    expect(await inSecond.evaluate(() => (globalThis as { taps?: number }).taps ?? 0)).toBe(1);
    expect(await inFirst.evaluate(() => (globalThis as { taps?: number }).taps ?? 0)).toBe(0);
    // The trace gets the screen the action left: the named window's.
    expect(traced.at(-1)?.location).toBe(second!.location);
    expect(traced.at(-1)?.tabs).toEqual({ count: 3, active: 1 });

    const field = await find('textbox', second!.id);
    await engine.perform!(field.ref, { kind: 'tap' }, operation(second!.id));
    await engine.keyboard!.type('hello', { replace: false }, operation(second!.id));
    await engine.keyboard!.press('!', operation(second!.id));
    expect(await inSecond.evaluate(() => document.querySelector('input')!.value)).toBe('hello!');
    expect(await inFirst.evaluate(() => document.querySelector('input')!.value)).toBe('');

    expect(await engine.readStyle!(field.ref, ['display'], operation(second!.id))).toMatchObject({ display: 'inline-block' });
    expect((await engine.viewportIntersection!(field.ref, operation(second!.id))).ratio).toBeGreaterThan(0);
    await engine.performAt!({ x: button.rect!.x + button.rect!.width / 2, y: button.rect!.y + button.rect!.height / 2 }, { kind: 'tap' }, operation(second!.id));
    expect(await inSecond.evaluate(() => (globalThis as { taps?: number }).taps ?? 0)).toBe(2);

    // The root is every window's: its swipe scrolls the one the operation names.
    await engine.perform!({ id: 'window', revision: '' }, { kind: 'swipe', direction: 'down' }, operation(third!.id));
    await expect.poll(() => members(third!.id).evaluate(() => scrollY)).toBeGreaterThan(0);
    expect(await inFirst.evaluate(() => scrollY)).toBe(0);
    expect(await inSecond.evaluate(() => scrollY)).toBe(0);

    expect((await screens(3)).map(({ active }) => active)).toEqual([true, false, false]);
  });

  it('refuses a ref of one window in a call that names another', async () => {
    const { engine, operation, screens, find, members } = await launchApp();
    const [first, second] = await screens(3);
    const button = await find('button', second!.id);
    await expect(engine.perform!(button.ref, { kind: 'tap' }, operation(first!.id))).rejects.toMatchObject({ code: 'NODE_STALE', message: expect.stringMatching(/another window than the one the call names/) });
    await expect(engine.perform!(button.ref, { kind: 'tap' }, operation(FIRST_SCREEN))).rejects.toMatchObject({ code: 'NODE_STALE' });
    await expect(engine.readStyle!(button.ref, ['display'], operation(first!.id))).rejects.toMatchObject({ code: 'NODE_STALE' });
    // A drag from one window never drops in another.
    const source = await find('button', first!.id);
    await expect(engine.perform!(source.ref, { kind: 'dragTo', target: button.ref }, operation(first!.id))).rejects.toMatchObject({ message: expect.stringMatching(/another window than the one the call names/) });
    expect(await members(second!.id).evaluate(() => (globalThis as { taps?: number }).taps ?? 0)).toBe(0);
  });

  it('fails a call that names a window that has closed, and never reads another in its place', async () => {
    const { engine, operation, screens, find } = await launchApp();
    const [first, second] = await screens(3);
    const button = await find('button', second!.id);
    await engine.screens!.close(second!.id, operation());
    await screens(2);
    const closed = operation(second!.id);
    await expect(engine.locate!(role('heading'), closed)).rejects.toMatchObject({ code: 'ACTION_FAILED', message: expect.stringMatching(/has closed/) });
    await expect(engine.observe!(closed)).rejects.toMatchObject({ code: 'ACTION_FAILED' });
    await expect(engine.perform!(button.ref, { kind: 'tap' }, closed)).rejects.toMatchObject({ code: 'ACTION_FAILED' });
    await expect(engine.perform!({ id: 'window', revision: '' }, { kind: 'swipe', direction: 'down' }, closed)).rejects.toMatchObject({ code: 'ACTION_FAILED' });
    await expect(engine.performAt!({ x: 10, y: 10 }, { kind: 'tap' }, closed)).rejects.toMatchObject({ code: 'ACTION_FAILED' });
    await expect(engine.keyboard!.press('a', closed)).rejects.toMatchObject({ code: 'ACTION_FAILED' });
    await expect(engine.session!.back!(closed)).rejects.toMatchObject({ code: 'ACTION_FAILED' });
    await expect(engine.artifacts!.screenshot('closed', closed)).rejects.toMatchObject({ code: 'ACTION_FAILED' });

    // The first window closes while the third stays open: the name stays closed, and the shown window moves on.
    await engine.screens!.close(first!.id, operation());
    const [left] = await screens(1);
    expect(left).toMatchObject({ title: 'Third', active: true, first: false });
    await expect(engine.locate!(role('heading'), operation(FIRST_SCREEN))).rejects.toMatchObject({ code: 'ACTION_FAILED', message: 'the first screen, the one `screen` stays on, has closed; context.screens() lists the open ones' });
    expect((await find('heading')).name).toBe('Third');

    // With no window left none has closed under the name: it reads as an app with no window does, and the next window to open is first.
    await engine.screens!.close(left!.id, operation());
    await screens(0);
    expect(await engine.locate!(role('heading'), operation(FIRST_SCREEN))).toEqual([]);
  });

  it('fails the read of a named window that closes while it is read, where a read that names none moves on', async () => {
    const directory = appDirectory();
    const windows = new Windows();
    const dialogs = new DialogRouter();
    const app = new AppProcess(resolveOptions({}), windows, dialogs);
    apps.push(app);
    const signal = new AbortController().signal;
    const operation = (screen?: string): OperationContext => ({ signal, timeoutMs: 10_000, runId: 'run', attemptId: 'attempt', origin: 'test', ...(screen === undefined ? {} : { screen }) });
    const attempt = { appLog: () => undefined, navigation: () => undefined, environment: () => undefined } as unknown as EngineAttemptContext;
    await app.launch({ executable: electronBinary(), projectRoot: directory, app: { appPath: '.' }, env: process.env, userDataDir: path.join(directory, 'data'), attempt }, { ...operation(), timeoutMs: 20_000 });
    await expect.poll(() => windows.open().length, { timeout: 10_000 }).toBe(3);
    const [first, second, third] = windows.open();

    // A window that closes under its read: closed as the read asks for its DOM, so the read fails as a closed window's does.
    const devtools = new DevTools();
    const read = devtools.read.bind(devtools);
    let closing: PageTarget | undefined;
    devtools.read = async (page, ...rest) => {
      if (page === closing) {
        closing = undefined;
        await app.closeWindow(page);
      }
      return await read(page, ...rest);
    };
    const surface = new ElectronSurface(resolveOptions({}));
    Object.assign(surface, { app, windowList: windows, dialogs, devtools });

    closing = second!.page;
    await expect(surface.locate(role('heading'), operation(screenId(second!)))).rejects.toMatchObject({ code: 'ACTION_FAILED', message: expect.stringMatching(/has closed/) });
    // The read ends as its window goes, which can be before the close event arrives.
    await expect.poll(() => second!.page.isClosed()).toBe(true);

    // The shown window that closes under a read with no window named: the one shown in its place is read, as before.
    windows.activate(third!);
    closing = third!.page;
    const [heading] = await surface.locate(role('heading'), operation());
    await expect.poll(() => third!.page.isClosed()).toBe(true);
    expect(heading?.name).toBe('First');
    expect(windows.current()).toBe(first);

    // The first window, named, with nothing left to read in its place.
    closing = first!.page;
    await expect(surface.observe(operation(screenId(first!)))).rejects.toMatchObject({ code: 'ACTION_FAILED' });
  });

  it('adds the window\'s URL, a CSS locator, and code in its page to each screen, for a background window too', async () => {
    const { engine, operation, screens, members } = await launchApp();
    const [first, second] = await screens(3);
    const inSecond = members(second!.id);
    expect(await inSecond.url()).toBe(second!.location);
    expect(await members(FIRST_SCREEN).url()).toBe(first!.location);
    expect(await inSecond.evaluate((suffix: string) => document.title + suffix, '!')).toBe('Second!');
    // A window's page, not the main process.
    expect(await inSecond.evaluate(() => typeof document)).toBe('object');
    const expression = inSecond.locator('.note') as unknown as LocatorExpression;
    expect(expression).toEqual({ kind: 'selector', selector: '.note' });
    const [note] = await engine.locate!(expression, operation(second!.id));
    await engine.perform!(note!.ref, { kind: 'fill', value: 'kept', sensitive: false }, operation(second!.id));
    expect(await inSecond.evaluate(() => document.querySelector('input')!.value)).toBe('kept');
    expect(() => inSecond.locator(' ')).toThrow(/screen\.locator\(\) takes a CSS selector string/);
    await expect(inSecond.evaluate(() => { throw new Error('boom'); })).rejects.toMatchObject({ code: 'EVALUATE_FAILED', message: expect.stringMatching(/^screen\.evaluate: /) });

    await engine.screens!.close(second!.id, operation());
    await screens(2);
    await expect(inSecond.url()).rejects.toMatchObject({ code: 'ACTION_FAILED' });
    await expect(inSecond.evaluate(() => 1)).rejects.toMatchObject({ code: 'ACTION_FAILED' });
    expect((await screens(2)).map(({ active }) => active)).toEqual([true, false]);
  });
});

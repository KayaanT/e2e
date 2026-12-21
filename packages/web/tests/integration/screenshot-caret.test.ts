import type { Browser, BrowserContext, Frame, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { EngineCall } from '@e2e-dev/core/engine';
import { BrowserConnection, defaultChromiumSandbox } from '../../src/browser-connection.ts';
import { CLOSED_SHADOW_ROOTS_INIT_SCRIPT } from '../../src/closed-shadow.ts';
import { capturePixels } from '../../src/observe.ts';
import { startFixtureApp, type FixtureApp } from '../helpers/fixture-app.ts';

const connection = new BrowserConnection();
let app: FixtureApp;
let context: BrowserContext;

beforeAll(async () => {
  app = await startFixtureApp();
  const browser: Browser = await connection.acquire({ name: 'chromium', headed: false, timeoutMs: 30_000, chromiumSandbox: defaultChromiumSandbox() });
  context = await browser.newContext({ viewport: { width: 320, height: 200 } });
  await context.addInitScript(CLOSED_SHADOW_ROOTS_INIT_SCRIPT);
});

afterAll(async () => {
  await context?.close();
  await connection.dispose();
  await app?.close();
});

const operation: EngineCall = {
  signal: new AbortController().signal,
  timeoutMs: 5_000,
  origin: 'agent',
};

type Editable = 'plain' | 'notes' | 'secret' | 'editor' | 'shadowed' | 'nested' | 'framed';

type Field = Editable | 'leaf';

interface Sample {
  readonly colors: Record<Field, string>;
  readonly adopted: [number, number, number, number];
}

function fixtureRoots(): [Document, ShadowRoot, ShadowRoot] {
  const tracker = (globalThis as unknown as Record<symbol, WeakMap<Element, ShadowRoot> | undefined>)[
    Symbol.for('e2e.closedShadowRoots')
  ];
  const closed = tracker?.get(document.getElementById('caret-host')!);
  if (closed === undefined) throw new Error('the fixture closed root was not recorded');
  const nested = closed.getElementById('inner-host')!.shadowRoot!;
  return [document, closed, nested];
}

function fixtureFrame(page: Page): Frame {
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
  if (frame === undefined) throw new Error('the fixture iframe is missing');
  return frame;
}

async function sample(page: Page): Promise<Sample> {
  const [colors, adopted] = await page.evaluate(`(() => {
    const roots = (${fixtureRoots.toString()})();
    const colors = {};
    for (const id of ['plain', 'notes', 'secret', 'editor', 'leaf']) colors[id] = getComputedStyle(roots[0].getElementById(id)).caretColor;
    colors.shadowed = getComputedStyle(roots[1].getElementById('shadowed')).caretColor;
    colors.nested = getComputedStyle(roots[2].getElementById('nested')).caretColor;
    return [colors, roots.map((root) => root.adoptedStyleSheets.length)];
  })()`) as [Record<Exclude<Field, 'framed'>, string>, [number, number, number]];
  const frame = fixtureFrame(page);
  const [framed, framedAdopted] = await frame.evaluate(() => [
    getComputedStyle(document.getElementById('framed')!).caretColor,
    document.adoptedStyleSheets.length,
  ] as const);
  return { colors: { ...colors, framed }, adopted: [...adopted, framedAdopted] };
}

async function focus(page: Page, editable: Editable): Promise<void> {
  if (editable === 'framed') {
    await fixtureFrame(page).evaluate(() => document.getElementById('framed')!.focus());
    return;
  }
  await page.evaluate(`(() => {
    const roots = (${fixtureRoots.toString()})();
    const holder = roots.find((root) => root.getElementById(${JSON.stringify(editable)}) !== null);
    holder.getElementById(${JSON.stringify(editable)}).focus();
  })()`);
}

async function watchStyleWrites(page: Page): Promise<() => Promise<string[]>> {
  const watch = () => {
    const into: string[] = [];
    (window as unknown as { styleMutations: string[] }).styleMutations = into;
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes' && record.attributeName === 'style') into.push((record.target as HTMLElement).id);
      }
    }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['style'] });
  };
  const read = () => (window as unknown as { styleMutations: string[] }).styleMutations;
  await page.evaluate(watch);
  await fixtureFrame(page).evaluate(watch);
  return async () => [...(await page.evaluate(read)), ...(await fixtureFrame(page).evaluate(read))];
}

function recordDuringCapture(page: Page, record: () => Promise<void>): void {
  const raw = page.screenshot.bind(page);
  vi.spyOn(page, 'screenshot').mockImplementation(async (options) => {
    await record();
    return raw(options);
  });
}

const VISIBLE: Sample['colors'] = {
  plain: 'rgb(0, 0, 0)',
  notes: 'rgb(0, 0, 0)',
  secret: 'rgb(0, 0, 0)',
  editor: 'rgb(0, 0, 0)',
  shadowed: 'rgb(255, 0, 0)',
  nested: 'rgb(0, 0, 0)',
  framed: 'rgb(0, 0, 0)',
  leaf: 'rgb(255, 0, 0)',
};

const ROOT_OF: Record<Editable, number> = { plain: 0, notes: 0, secret: 0, editor: 0, shadowed: 1, nested: 2, framed: 3 };

it.each(Object.keys(ROOT_OF) as Editable[])('hides the caret of a focused %s and restores its root afterwards', async (editable) => {
  const page = await context.newPage();
  try {
    await page.goto(`${app.url}/caret`);
    await focus(page, editable);
    const styleWrites = await watchStyleWrites(page);
    const before = await sample(page);
    expect(before).toEqual({ colors: VISIBLE, adopted: [0, 0, 0, 0] });
    const during: Sample[] = [];
    recordDuringCapture(page, async () => {
      during.push(await sample(page));
    });

    const capture = await capturePixels(page, operation);

    expect(new DataView(capture.pixels.data.buffer, capture.pixels.data.byteOffset).getUint32(16)).toBe(320);
    expect(capture.maskedRegionCount).toBeGreaterThan(0);
    expect(capture.maskingProven).toBe(true);
    expect(await styleWrites()).toEqual([]);
    const adopted: Sample['adopted'] = [0, 0, 0, 0];
    adopted[ROOT_OF[editable]] = 1;
    expect(during).toEqual([{ colors: { ...VISIBLE, [editable]: 'rgba(0, 0, 0, 0)' }, adopted }]);
    expect(await sample(page)).toEqual(before);
  } finally {
    await page.close();
  }
});

it('adopts no stylesheet when no editable is focused', async () => {
  const page = await context.newPage();
  try {
    await page.goto(`${app.url}/caret`);
    const styleWrites = await watchStyleWrites(page);
    const during: Sample[] = [];
    recordDuringCapture(page, async () => {
      during.push(await sample(page));
    });

    await capturePixels(page, operation);

    expect(during).toEqual([{ colors: VISIBLE, adopted: [0, 0, 0, 0] }]);
    expect(await styleWrites()).toEqual([]);
    expect(await sample(page)).toEqual({ colors: VISIBLE, adopted: [0, 0, 0, 0] });
  } finally {
    await page.close();
  }
});

it('hides the caret of an editable focused while the capture runs, and stops following focus afterwards', async () => {
  const page = await context.newPage();
  try {
    await page.goto(`${app.url}/caret`);
    await focus(page, 'plain');
    const during: Sample[] = [];
    recordDuringCapture(page, async () => {
      await focus(page, 'nested');
      during.push(await sample(page));
    });

    await capturePixels(page, operation);

    expect(during).toEqual([{ colors: { ...VISIBLE, nested: 'rgba(0, 0, 0, 0)' }, adopted: [1, 0, 1, 0] }]);
    await focus(page, 'shadowed');
    expect(await sample(page)).toEqual({ colors: VISIBLE, adopted: [0, 0, 0, 0] });
  } finally {
    await page.close();
  }
});

it('hides the caret of focus that moves within a closed shadow root during the capture', async () => {
  const page = await context.newPage();
  try {
    await page.goto(`${app.url}/caret`);
    await focus(page, 'shadowed');
    const during: Sample[] = [];
    recordDuringCapture(page, async () => {
      await focus(page, 'nested');
      during.push(await sample(page));
    });

    await capturePixels(page, operation);

    expect(during).toEqual([{ colors: { ...VISIBLE, nested: 'rgba(0, 0, 0, 0)' }, adopted: [0, 1, 1, 0] }]);
    await focus(page, 'shadowed');
    await focus(page, 'nested');
    expect(await sample(page)).toEqual({ colors: VISIBLE, adopted: [0, 0, 0, 0] });
  } finally {
    await page.close();
  }
});

it('hides the caret inside a nested contenteditable that sets its own caret color', async () => {
  const page = await context.newPage();
  try {
    await page.goto(`${app.url}/caret`);
    await page.evaluate(() => {
      const leaf = document.getElementById('leaf')!;
      document.getElementById('outer')!.focus();
      getSelection()!.collapse(leaf.firstChild, 1);
    });
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('outer');
    const before = await sample(page);
    expect(before).toEqual({ colors: VISIBLE, adopted: [0, 0, 0, 0] });
    const during: Sample[] = [];
    recordDuringCapture(page, async () => {
      during.push(await sample(page));
    });

    await capturePixels(page, operation);

    expect(during).toEqual([{ colors: { ...VISIBLE, leaf: 'rgba(0, 0, 0, 0)' }, adopted: [1, 0, 0, 0] }]);
    expect(await sample(page)).toEqual(before);
  } finally {
    await page.close();
  }
});

it('restores every root when the screenshot fails', async () => {
  const page = await context.newPage();
  try {
    await page.goto(`${app.url}/caret`);
    await focus(page, 'shadowed');
    const before = await sample(page);
    vi.spyOn(page, 'screenshot').mockImplementation(async () => {
      throw new Error('capture failed');
    });

    await expect(capturePixels(page, operation)).rejects.toThrow('capture failed');

    expect(await sample(page)).toEqual(before);
  } finally {
    await page.close();
  }
});

it('hides the caret on a page whose style-src policy blocks style elements', async () => {
  const page = await context.newPage();
  try {
    await page.goto(`${app.url}/caret-csp`);
    const caretColor = () => page.evaluate(() => getComputedStyle(document.getElementById('plain')!).caretColor);
    expect(
      await page.evaluate(() => {
        const style = document.createElement('style');
        style.textContent = 'input { caret-color: transparent !important; }';
        document.head.append(style);
        return getComputedStyle(document.getElementById('plain')!).caretColor;
      }),
    ).toBe('rgb(0, 0, 0)');
    await page.focus('#plain');
    const during: string[] = [];
    const raw = page.screenshot.bind(page);
    vi.spyOn(page, 'screenshot').mockImplementation(async (options) => {
      during.push(await caretColor());
      return raw(options);
    });

    await capturePixels(page, operation);

    expect(during).toEqual(['rgba(0, 0, 0, 0)']);
    expect(await caretColor()).toBe('rgb(0, 0, 0)');
    expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBe(0);
  } finally {
    await page.close();
  }
});

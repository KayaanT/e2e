/** The web engine's intake: Playwright carries the reader into Chromium. */

import { chromium, type Frame, type JSHandle } from 'playwright-core';
import { captureDocument } from '../../../packages/web/src/observation.ts';
import { readDocumentSemanticsFunction } from '@e2e-dev/dom';
import { installReaderScripts } from '../../../packages/web/src/document-scripts.ts';
import { Published } from '../../../packages/web/tests/helpers/published.ts';
import { NODE_BUDGET, READ_TIMEOUT_MS, TEST_ID_ATTRIBUTE, VIEWPORT, type Intake, type RawNode } from './intake.ts';

/**
 * The Chromium build Playwright launches headless, asked of a browser it
 * launched: Playwright has no public name for its headless shell's path, and
 * Chromium tells its command line only to a client that launched it for
 * automation. The bidi intake runs on this build, so the two differ in the
 * engine, never in the browser.
 */
export async function playwrightChromiumExecutable(): Promise<string> {
  const browser = await chromium.launch({ args: ['--enable-automation'] });
  try {
    const session = await browser.newBrowserCDPSession();
    const { arguments: commandLine } = await session.send('Browser.getBrowserCommandLine');
    return commandLine[0]!;
  } finally {
    await browser.close();
  }
}

type EvaluateHandle = (this: Frame, pageFunction: unknown, arg?: unknown) => Promise<JSHandle>;

export const webIntake: Intake = {
  name: 'web',
  async open(site) {
    const browser = await chromium.launch();
    const page = await (async () => {
      // As the engine opens an attempt: the reader's scripts and nothing else, so timers run as they do on every other intake.
      const context = await browser.newContext({ viewport: VIEWPORT });
      await installReaderScripts(context);
      return context.newPage();
    })().catch(async (cause: unknown) => {
      await browser.close();
      throw cause;
    });
    // The capture hands each document's read straight to its projection and
    // reaches a child frame through the frame's element, so the one place
    // every document's raw answer passes is the frame's own `evaluateHandle`.
    const frames = Object.getPrototypeOf(page.mainFrame()) as { evaluateHandle: EvaluateHandle };
    const evaluateHandle = frames.evaluateHandle;
    let documents: RawNode[][] = [];
    frames.evaluateHandle = async function (pageFunction, arg) {
      const handle = await evaluateHandle.call(this, pageFunction, arg);
      if (pageFunction === readDocumentSemanticsFunction) documents.push(await handle.evaluate((observation) => (observation as { nodes: RawNode[] }).nodes));
      return handle;
    };
    let nextId = 1;
    return {
      async read(url) {
        await page.goto(url);
        documents = [];
        const published = new Published();
        try {
          const { tree } = await captureDocument(
            {
              testIdAttribute: TEST_ID_ATTRIBUTE,
              site,
              reserveIds: (count) => {
                const first = nextId;
                nextId += count;
                return first;
              },
              commit: published.commit,
            },
            page.mainFrame(),
            { framePath: [], budget: NODE_BUDGET, deadline: Date.now() + READ_TIMEOUT_MS, signal: new AbortController().signal },
          );
          return { documents, tree };
        } finally {
          published.dispose();
        }
      },
      async close() {
        frames.evaluateHandle = evaluateHandle;
        await browser.close();
      },
    };
  },
};

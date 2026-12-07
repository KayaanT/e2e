import type { BrowserContext } from 'playwright-core';
import { READER_INIT_SCRIPTS } from '@e2e-dev/dom';

/**
 * Registers the scripts every document of `context` runs before its own, the
 * ones the reader depends on: the record of closed shadow roots and the order
 * modal dialogs were shown in. Anything that reads a page as the engine does
 * (a test harness, the golden observations) opens its context through this,
 * so a script added here reaches it too.
 */
export async function installReaderScripts(context: BrowserContext): Promise<void> {
  for (const script of READER_INIT_SCRIPTS) await context.addInitScript(script);
}

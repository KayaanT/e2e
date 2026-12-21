import type { BrowserContext } from 'playwright-core';
import { READER_INIT_SCRIPTS } from '@e2e-dev/dom';

export async function installReaderScripts(context: BrowserContext): Promise<void> {
  for (const script of READER_INIT_SCRIPTS) await context.addInitScript(script);
}

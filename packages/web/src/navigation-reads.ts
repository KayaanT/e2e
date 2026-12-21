import type { Page } from 'playwright-core';
import { Deadline, EngineError, type EngineCall } from '@e2e-dev/core/engine';
import { NAVIGATION_EVENT_GRACE_MS, watchDocuments } from './document-watch.ts';
import { isClassified, isNavigationRace, isPwTimeout } from './support.ts';

export async function throughNavigation<T>(page: Page, operation: EngineCall, work: () => Promise<T>): Promise<T> {
  const deadline = new Deadline(operation.timeoutMs);
  const documents = watchDocuments(page);
  try {
    return await work();
  } catch (cause) {
    if (await replacedUnder(documents, cause, operation, deadline)) await untilLoaded(page, deadline);
    throw cause;
  } finally {
    documents.stop();
  }
}

export async function readThroughNavigation<T>(
  page: Page,
  operation: EngineCall,
  label: string,
  read: (deadline: Deadline) => Promise<T>,
  options: { readonly waitForMainFrameLoad?: boolean } = {},
): Promise<T> {
  const deadline = new Deadline(operation.timeoutMs);
  const frames = options.waitForMainFrameLoad === true ? 'main' : 'every';
  for (;;) {
    const documents = watchDocuments(page, frames);
    try {
      return await read(deadline);
    } catch (cause) {
      if (!(await replacedUnder(documents, cause, operation, deadline))) throw cause;
      const load = options.waitForMainFrameLoad === true ? await untilLoaded(page, deadline) : undefined;
      if (operation.signal.aborted) throw cause;
      if (load === 'timed-out' || deadline.expired()) {
        throw new EngineError('OPERATION_TIMEOUT', `${label} timed out after ${operation.timeoutMs}ms while the page replaced its document`, { retryable: false, cause });
      }
    } finally {
      documents.stop();
    }
  }
}

async function untilLoaded(page: Page, deadline: Deadline): Promise<'loaded' | 'timed-out' | 'failed'> {
  try {
    await page.waitForLoadState('load', { timeout: Math.max(1, deadline.remaining()) });
    return 'loaded';
  } catch (cause) {
    return isPwTimeout(cause) ? 'timed-out' : 'failed';
  }
}

async function replacedUnder(documents: ReturnType<typeof watchDocuments>, cause: unknown, operation: EngineCall, deadline: Deadline): Promise<boolean> {
  if (isClassified(cause) || isPwTimeout(cause) || operation.signal.aborted) return false;
  if (!documents.replaced() && isNavigationRace(cause)) await documents.whenReplaced(Math.min(NAVIGATION_EVENT_GRACE_MS, deadline.remaining()));
  return documents.replaced();
}

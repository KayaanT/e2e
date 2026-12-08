/** Watching a page for the documents it replaces while a capture or a page call reads one. */

import type { Page } from 'playwright-core';

/**
 * How long a screenshot or a page call waits for the navigation event after Playwright has
 * already reported the document's context destroyed. The event is the commit
 * that destroyed the context, queued behind the capture's rejection.
 */
export const NAVIGATION_EVENT_GRACE_MS = 250;

/** Watches `page` until `stop` for a frame that navigates or detaches, either of which can replace a document a capture is reading. A same-document navigation counts too: the page does not tell the two apart here. */
export function watchDocuments(page: Page): {
  readonly replaced: () => boolean;
  readonly stop: () => void;
  /** Resolves when a document has been replaced, or after `timeoutMs` if none was. */
  readonly whenReplaced: (timeoutMs: number) => Promise<void>;
} {
  let replaced = false;
  let notify: (() => void) | undefined;
  const mark = (): void => {
    replaced = true;
    notify?.();
  };
  page.on('framenavigated', mark);
  page.on('framedetached', mark);
  return {
    replaced: () => replaced,
    whenReplaced: (timeoutMs) => {
      if (replaced || timeoutMs <= 0) return Promise.resolve();
      return new Promise((resolve) => {
        const timer = setTimeout(done, timeoutMs);
        notify = done;
        function done(): void {
          clearTimeout(timer);
          notify = undefined;
          resolve();
        }
      });
    },
    stop: () => {
      page.off('framenavigated', mark);
      page.off('framedetached', mark);
    },
  };
}

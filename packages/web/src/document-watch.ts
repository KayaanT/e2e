import type { Frame, Page } from 'playwright-core';

export const NAVIGATION_EVENT_GRACE_MS = 250;

export function watchDocuments(page: Page, frames: 'main' | 'every' = 'every'): {
  readonly replaced: () => boolean;
  readonly stop: () => void;
  readonly whenReplaced: (timeoutMs: number) => Promise<void>;
} {
  let replaced = false;
  let notify: (() => void) | undefined;
  const mark = (frame: Frame): void => {
    if (frames === 'main' && frame !== page.mainFrame()) return;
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

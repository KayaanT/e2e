import type { Page } from 'playwright-core';
import type { EngineCall, EngineSnapshot } from '@e2e-dev/core/engine';
import { captureObservation, type CaptureSettings } from './observation-capture.ts';
import { withOperationDeadline } from './operation-budget.ts';
import { RefRegistry } from './refs.ts';
import type { TabTarget } from './tab-target.ts';

const TRACE_SCREEN_TIMEOUT_MS = 1_000;
const ENVIRONMENT_TIMEOUT_MS = 1_000;

export class TraceFeed {
  constructor(
    private readonly emit: (snapshot: EngineSnapshot) => void,
    private readonly tab: (screen: string | undefined) => Pick<TabTarget, 'page' | 'refs'> | undefined,
    private readonly settings: CaptureSettings,
  ) {}

  async screenAfterAction(operation: EngineCall): Promise<void> {
    if (operation.signal.aborted) return;
    try {
      const tab = this.tab(operation.screenId);
      if (tab === undefined) return;
      const { page, refs } = tab;
      const budget = { signal: operation.signal, timeoutMs: TRACE_SCREEN_TIMEOUT_MS };
      const captured = await withOperationDeadline(budget, 'trace screen', (remaining) =>
        captureObservation(page, refs, this.settings, { ...operation, ...remaining() }, undefined),
      );
      RefRegistry.dispose(captured.generation);
      this.emit(captured.snapshot);
    } catch {
    }
  }
}

export async function environmentFacts(browser: { name: string; version: string } | undefined, page: Page | undefined, signal: AbortSignal): Promise<Record<string, string>> {
  const facts: Record<string, string> = browser === undefined ? {} : { browser: `${browser.name} ${browser.version}` };
  if (page === undefined || page.isClosed()) return facts;
  const budget = { signal: AbortSignal.any([signal, AbortSignal.timeout(ENVIRONMENT_TIMEOUT_MS)]), timeoutMs: ENVIRONMENT_TIMEOUT_MS };
  const userAgent = await withOperationDeadline(budget, 'user agent', () => page.evaluate(() => navigator.userAgent)).catch(() => undefined);
  return typeof userAgent === 'string' ? { ...facts, 'user agent': userAgent } : facts;
}

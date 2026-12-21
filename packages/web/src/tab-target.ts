import type { Page } from 'playwright-core';
import { callAborted, EngineError, raceAbort, type EngineCall } from '@e2e-dev/core/engine';
import type { AttemptSession, AttemptTab } from './attempt-session.ts';
import type { RefRegistry } from './refs.ts';

export const NO_PAGE_OPEN = 'no app page is open; call app.open() or screen.navigate() first';

export interface OpenPage {
  readonly openPage?: boolean;
}

export class TabTarget {
  readonly page: Page;
  private readonly connection: object;

  constructor(private readonly session: AttemptSession, readonly tab: AttemptTab, private readonly named: boolean) {
    this.page = tab.page;
    this.connection = session.token();
  }

  get refs(): RefRegistry {
    return this.tab.refs;
  }

  check(): void {
    this.session.check(this.connection);
    const current = this.named ? this.session.isOpen(this.tab) : this.session.shownTab() === this.tab;
    if (!current || this.tab.page !== this.page) {
      throw new EngineError('NODE_STALE', 'the tab changed while reading the screen', { retryable: true });
    }
  }

  checkpoint(signal: AbortSignal, label: string): () => void {
    return () => {
      if (signal.aborted) throw callAborted(signal, label);
      this.check();
    };
  }

  closed(): boolean {
    return this.session.tabClosed(this.page);
  }

  observed(): void {
    this.check();
    this.tab.observed = true;
  }

  requireObservation(): void {
    if (!this.tab.observed) throw new EngineError('NODE_STALE', 'observe the screen again after CDP recovery before acting', { retryable: true });
  }

  async observeInTurn<T>(operation: EngineCall, capture: (operation: EngineCall) => Promise<T>): Promise<T> {
    const queued = Date.now();
    const before = this.tab.observing;
    let finished!: () => void;
    const mine = new Promise<void>((resolve) => { finished = resolve; });
    this.tab.observing = before.then(() => mine);
    try {
      await raceAbort(before, operation.signal, 'observe');
      return await capture({ ...operation, timeoutMs: Math.max(1, operation.timeoutMs - (Date.now() - queued)) });
    } finally {
      finished();
    }
  }
}

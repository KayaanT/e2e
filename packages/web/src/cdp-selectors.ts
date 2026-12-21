import type { BrowserContext, Page } from 'playwright-core';
import { callAborted, EngineError } from '@e2e-dev/core/engine';
import type { ConnectionBudget } from './operation-budget.ts';
import { CLOSED_SHADOW_ROOTS_KEY } from './closed-shadow.ts';
import { SELECTOR_ENGINES } from './selector-engines.ts';

interface SelectorChannel {
  registerSelectorEngine(
    params: { readonly selectorEngine: { readonly name: string; readonly source: string; readonly contentScript: boolean } },
    options: { readonly timeout: number; readonly signal: AbortSignal },
  ): Promise<unknown>;
}

export async function registerCdpSelectors(context: BrowserContext, budget: ConnectionBudget): Promise<void> {
  if (budget.signal.aborted) throw callAborted(budget.signal, 'CDP selector registration');
  if (budget.timeoutMs <= 0) {
    throw new EngineError('OPERATION_TIMEOUT', 'CDP selector registration timed out', { retryable: false });
  }
  const channel: unknown = Reflect.get(context, '_channel');
  const register: unknown = channel !== null && typeof channel === 'object' ? Reflect.get(channel, 'registerSelectorEngine') : undefined;
  if (typeof register !== 'function') {
    throw new EngineError('UNSUPPORTED_CAPABILITY', 'this Playwright version cannot register selector engines in the CDP context; locators and secure-field masks need them', { retryable: false });
  }
  for (const { name, source } of SELECTOR_ENGINES) {
    try {
      await (channel as SelectorChannel).registerSelectorEngine({ selectorEngine: {
        name,
        source: `(${source})(undefined)`,
        contentScript: false,
      } }, { timeout: budget.timeoutMs, signal: budget.signal });
    } catch (cause) {
      const duplicate = `"${name}" selector engine has been already registered`;
      if (!(cause instanceof Error) || !cause.message.endsWith(duplicate)) throw cause;
    }
  }
}

export async function requireCdpShadowTracking(page: Page, budget: ConnectionBudget): Promise<void> {
  if (budget.signal.aborted) throw callAborted(budget.signal, 'CDP tracking verification');
  const tracked = await Promise.all(page.frames().map((frame) =>
    frame.evaluate((key) => Symbol.for(key) in globalThis, CLOSED_SHADOW_ROOTS_KEY),
  ));
  if (budget.signal.aborted) throw callAborted(budget.signal, 'CDP tracking verification');
  if (tracked.some((present) => !present)) {
    throw new EngineError('ENGINE_FAILURE', 'CDP recovery failed: closed shadow root tracking is unavailable after a document changed while disconnected; locators and secure-field masks need it', { retryable: false });
  }
}

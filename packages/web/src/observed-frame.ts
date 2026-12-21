import type { ElementHandle, Frame, Locator } from 'playwright-core';
import { EngineError } from '@e2e-dev/core/engine';
import { isOnSiteFrame } from './observation.ts';
import type { TabTarget } from './tab-target.ts';

export async function withObservedFrame<T>(
  tab: TabTarget,
  site: string | undefined,
  id: string,
  selectors: readonly string[],
  read: (target: ElementHandle<Element>, frames: ElementHandle<Element>[]) => Promise<T>,
): Promise<T | undefined> {
  const target = await tab.refs.observedElement(id).catch((cause: unknown) => {
    if (cause instanceof EngineError && cause.code === 'NODE_STALE' && cause.retryable) return undefined;
    throw cause;
  });
  if (target === undefined) return undefined;
  const owner = await target.ownerFrame().catch(() => null);
  const ancestors: Frame[] = [];
  for (let at = owner; at !== null && at.parentFrame() !== null; at = at.parentFrame()) ancestors.unshift(at);
  if (selectors.length === 0 || ancestors.length !== selectors.length) return undefined;
  const frames: ElementHandle<Element>[] = [];
  try {
    let frame = tab.page.mainFrame();
    for (const [index, selector] of selectors.entries()) {
      const matches = await frame.locator(selector).elementHandles() as ElementHandle<Element>[];
      frames.push(...matches);
      if (matches.length !== 1) return undefined;
      const child = await matches[0]!.contentFrame();
      if (child === null || child !== ancestors[index] || !isOnSiteFrame(child.url(), site)) return undefined;
      frame = child;
    }
    return await read(target, frames);
  } finally {
    for (const frame of frames) void frame.dispose().catch(() => undefined);
  }
}

export async function probeMatches(target: ElementHandle<Element>, locator: Locator): Promise<ElementHandle<Element>[]> {
  const selector: unknown = Reflect.get(locator, '_selector');
  if (typeof selector !== 'string' || selector === '') {
    throw new EngineError('UNSUPPORTED_CAPABILITY', 'Playwright did not expose the compiled locator selector', { retryable: false });
  }
  const documentHandle = await target.evaluateHandle(() => document);
  try {
    const root = documentHandle.asElement();
    if (root === null) return [];
    return await root.$$(selector);
  } finally {
    void documentHandle.dispose().catch(() => undefined);
  }
}

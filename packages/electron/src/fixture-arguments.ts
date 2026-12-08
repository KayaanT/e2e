/** What the `electron` fixture and each screen's members check of a test's arguments alike. */

import { isSecret, TestError, type EngineFixtureContext, type Locator } from '@e2e-dev/core/engine';

/** A locator for a CSS selector, in the window the context's operations go to. */
export function selectorLocator(context: EngineFixtureContext, selector: string, api: string): Locator {
  if (typeof selector !== 'string' || selector.trim() === '') throw new TestError('INVALID_ARGUMENT', `${api} takes a CSS selector string`);
  return context.locator({ kind: 'selector', selector });
}

/** Whether a value is a secret handle or holds one in an array or a plain object, at any depth. */
export function holdsSecret(value: unknown, seen = new Set<unknown>()): boolean {
  if (isSecret(value)) return true;
  if (typeof value !== 'object' || value === null || seen.has(value)) return false;
  seen.add(value);
  return (Array.isArray(value) ? value : Object.values(value)).some((item) => holdsSecret(item, seen));
}

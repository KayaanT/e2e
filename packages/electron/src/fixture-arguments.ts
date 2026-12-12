/** What the electron members on `context` and each screen's members check of a test's arguments alike. */

import { customLocator, isSecret, TestError, type Locator, type Screen } from '@e2e-dev/core/engine';
import { selectorExpression } from './locate.ts';

/** A locator for a CSS selector, in the window `screen` reads. */
export function selectorLocator(screen: Screen, selector: string, api: string): Locator {
  if (typeof selector !== 'string' || selector.trim() === '') throw new TestError('INVALID_ARGUMENT', `${api} takes a CSS selector string`);
  return customLocator(screen, selectorExpression(selector));
}

/** Whether a value is a secret handle or holds one in an array or a plain object, at any depth. */
export function holdsSecret(value: unknown, seen = new Set<unknown>()): boolean {
  if (isSecret(value)) return true;
  if (typeof value !== 'object' || value === null || seen.has(value)) return false;
  seen.add(value);
  return (Array.isArray(value) ? value : Object.values(value)).some((item) => holdsSecret(item, seen));
}

/**
 * The `timeout` option of an options bag, whatever else the bag holds. Typed
 * as milliseconds, not checked: the step builder fails a call whose timeout
 * is no number of milliseconds.
 */
export function timeoutOption(options: unknown): number | undefined {
  return typeof options === 'object' && options !== null ? (options as { readonly timeout?: number }).timeout : undefined;
}

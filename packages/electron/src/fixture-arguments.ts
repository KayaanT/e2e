import { customLocator, isSecret, TestError, type Locator, type ScreenScope } from '@e2e-dev/core/engine';
import { selectorExpression } from './locate.ts';

export function selectorLocator(screen: ScreenScope, selector: string): Locator {
  if (typeof selector !== 'string' || selector.trim() === '') throw new TestError('INVALID_ARGUMENT', 'screen.locator() takes a CSS selector string');
  return customLocator(screen, selectorExpression(selector));
}

export function holdsSecret(value: unknown, seen = new Set<unknown>()): boolean {
  if (isSecret(value)) return true;
  if (typeof value !== 'object' || value === null || seen.has(value)) return false;
  seen.add(value);
  return (Array.isArray(value) ? value : Object.values(value)).some((item) => holdsSecret(item, seen));
}

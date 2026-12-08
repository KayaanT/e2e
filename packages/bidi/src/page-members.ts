/**
 * What the `browser` fixture and every `screen` of a bidi target share:
 * `url`, `goto`, `locator`, and `evaluate`, on the tab the fixture context's
 * operations name. The browser's name no screen, so they go to the shown
 * tab; a screen's name that screen's tab.
 */

import {
  ConfigurationError,
  isSecret,
  rejectUnknownOptions,
  stepTimeout,
  TestError,
  validateJsonValue,
  type EngineFixtureContext,
  type FixtureOperations,
  type JsonValue,
  type OperationContext,
} from '@e2e-dev/core/engine';
import { decodeEvaluation, evaluationDeclaration, localValue, pageFunctionSource } from './evaluation.ts';
import type { BidiBrowser } from './fixtures.ts';
import type { BidiSurface } from './surface.ts';

export type PageMembers = Pick<BidiBrowser, 'url' | 'goto' | 'locator' | 'evaluate'>;

/** How the harness records the page members: a navigation owns its deadline, the rest take the action timeout. */
export const PAGE_OPERATIONS = {
  goto: { kind: 'resource', timeout: false, label: (url) => String(url) },
  url: { kind: 'resource' },
  evaluate: { kind: 'resource' },
} as const satisfies FixtureOperations<PageMembers>;

/** A navigation's budget: the call's own timeout, else the test timeout, since a document load is not an action. */
export function navigationOperation(context: EngineFixtureContext, api: string, options: { readonly timeout?: number } | undefined): OperationContext {
  return context.operation(stepTimeout(options?.timeout, api) ?? context.timeouts.test);
}

export function requireSelector(method: string, selector: unknown): string {
  if (typeof selector !== 'string' || selector.length === 0) throw new TestError('INVALID_LOCATOR', `${method}() requires a nonempty selector`);
  return selector;
}

/** The page members of `owner` (`browser`, or `screen`), which names them in their failures. */
export function pageMembers(surface: BidiSurface, context: EngineFixtureContext, owner: 'browser' | 'screen'): PageMembers {
  return {
    async goto(url, options) {
      const api = `${owner}.goto`;
      rejectUnknownOptions(api, options, ['waitUntil', 'timeout']);
      const waitUntil = options?.waitUntil ?? 'load';
      if (waitUntil !== 'load' && waitUntil !== 'domcontentloaded') {
        throw new TestError('INVALID_ARGUMENT', `${api}({ waitUntil }) takes 'load' or 'domcontentloaded' on a bidi() target, not ${JSON.stringify(waitUntil)}`);
      }
      const resolved = context.app.resolveUrl(url);
      const operation = navigationOperation(context, api, options);
      await surface.navigate(resolved, waitUntil === 'load' ? 'complete' : 'interactive', operation, api);
    },
    async url() {
      const operation = context.operation();
      return await surface.currentUrl(surface.tabFor(operation), operation);
    },
    locator: (selector) => context.locator({ kind: 'selector', selector: requireSelector(`${owner}.locator`, selector) }),
    async evaluate<T extends JsonValue>(fn: string | ((arg?: never) => T | Promise<T>), arg?: JsonValue): Promise<T> {
      const api = `${owner}.evaluate`;
      if (typeof fn !== 'string' && typeof fn !== 'function') throw new TestError('INVALID_ARGUMENT', `${api} takes a function or a string expression`);
      if (holdsSecret(arg)) throw new ConfigurationError('POLICY_DENIED', `${api} cannot take a secret as its argument: fill it into a field with locator.fill`);
      const source = typeof fn === 'string' ? fn : pageFunctionSource(fn);
      validateJsonValue(arg, 'evaluate argument');
      const declaration = evaluationDeclaration(source, arg !== undefined);
      const operation = context.operation();
      const report = await surface.evaluate(surface.tabFor(operation), declaration, localValue(arg), operation, api);
      return decodeEvaluation(report) as T;
    },
  };
}

/** `Engine.members.screen`: the page members of one screen, on that screen's tab whichever one is shown. */
export function createScreenMembers(surface: BidiSurface, context: EngineFixtureContext): PageMembers {
  return context.fixture('screen', pageMembers(surface, context, 'screen'), PAGE_OPERATIONS);
}

/** Whether a value is a secret handle or holds one in an array or a plain object, at any depth. */
function holdsSecret(value: unknown, seen = new Set<unknown>()): boolean {
  if (isSecret(value)) return true;
  if (typeof value !== 'object' || value === null || seen.has(value)) return false;
  seen.add(value);
  return (Array.isArray(value) ? value : Object.values(value)).some((item) => holdsSecret(item, seen));
}

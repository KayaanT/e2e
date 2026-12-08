/**
 * The page calls the `browser` fixture and each `screen` share: `goto`,
 * `url`, `locator`, and `evaluate`. One implementation serves both, on the
 * tab the fixture context's operations name (`OperationContext.screen`): the
 * tab shown for `browser`, the screen's own tab for a `screen`.
 */

import type { JsonValue, Locator } from '@e2e-dev/core';
import {
  Deadline,
  rejectUnknownOptions,
  stepTimeout,
  TestError,
  validateJsonValue,
  type EngineFixtureContext,
  type OperationContext,
} from '@e2e-dev/core/engine';
import { compileEvaluation, decodeEvaluation, pageFunctionSource } from './evaluation.ts';
import { pageScriptFailure } from './support.ts';
import type { PlaywrightSurface } from './surface.ts';

/** What `goto` takes beside the URL. */
export interface GotoOptions {
  waitUntil?: 'load' | 'domcontentloaded' | 'networkidle';
  timeout?: number;
}

export interface PageMembers {
  /**
   * Runs one navigation within its budget: the call's own timeout, else the
   * test timeout the harness gives `app.open` - a document load is not an
   * action and must not be cut at the action timeout.
   */
  navigation(api: string, options: { timeout?: number } | undefined, run: (operation: OperationContext) => Promise<void>): Promise<void>;
  goto(url: string, options?: GotoOptions): Promise<void>;
  /** The page URL, read within the action timeout or, for a matcher poll, within the poll's deadline. */
  url(deadline?: Deadline): Promise<string>;
  locator(selector: string, options?: { within?: Locator }): Locator;
  evaluate<T extends JsonValue>(fn: string | ((arg?: never) => T | Promise<T>), arg?: JsonValue): Promise<T>;
}

export function requireSelector(method: string, selector: unknown): string {
  if (typeof selector !== 'string' || selector.length === 0) {
    throw new TestError('INVALID_LOCATOR', `${method}() requires a nonempty selector`);
  }
  return selector;
}

/** Builds the shared page calls; `owner` names the object they are on in messages: `browser`, or `screen`. */
export function createPageMembers(surface: PlaywrightSurface, context: EngineFixtureContext, owner: string): PageMembers {
  const navigation: PageMembers['navigation'] = (api, options, run) => {
    const operation = context.operation(stepTimeout(options?.timeout, api) ?? context.timeouts.test);
    return surface.guard(operation, 'navigation', run);
  };
  return {
    navigation,
    goto(url, options) {
      const resolved = context.app.resolveUrl(url);
      return navigation(`${owner}.goto`, options, (operation) => surface.navigating(
        operation,
        (page) => page.goto(resolved, { waitUntil: options?.waitUntil ?? 'load', timeout: operation.timeoutMs }),
        { openPage: true },
      ));
    },
    url: (deadline) =>
      surface.guard(context.operation(deadline?.remaining()), 'url', (operation) => surface.onTab(operation, async ({ page }) => page.url())),
    locator(selector, options) {
      const valid = requireSelector(`${owner}.locator`, selector);
      rejectUnknownOptions(`${owner}.locator`, options, ['within'], 'INVALID_LOCATOR');
      const within = options?.within;
      if (within === undefined) return context.locator({ kind: 'selector', selector: valid });
      return context.locator({ kind: 'selector', selector: valid, scope: context.expressionOf(`${owner}.locator({ within })`, within) });
    },
    async evaluate<T extends JsonValue>(fn: string | ((arg?: never) => T | Promise<T>), arg?: JsonValue): Promise<T> {
      const source = typeof fn === 'string' ? fn : pageFunctionSource(fn);
      validateJsonValue(arg, 'evaluate argument');
      const evaluate = compileEvaluation(source, arg !== undefined);
      // JSON safety is checked above; Playwright's recursive argument type cannot expand JsonValue.
      const input: unknown = arg;
      // A handle, not a value: the boundary resolves to a string, which Playwright
      // keeps out of its in-page serializer when it is taken back from a handle.
      const report = await surface.guard(context.operation(), 'evaluate', (operation) => surface.onTab(operation, async ({ page }) => {
        try {
          const handle = await page.evaluateHandle(evaluate, input);
          try {
            return await handle.jsonValue();
          } finally {
            await handle.dispose().catch(() => undefined);
          }
        } catch (cause) {
          throw (await pageScriptFailure(page, cause, 'evaluate', operation.timeoutMs)) ?? cause;
        }
      }));
      return decodeEvaluation(report) as T;
    },
  };
}

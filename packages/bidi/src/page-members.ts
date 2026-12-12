/**
 * What `context` and every `screen` of a bidi target share: `url`,
 * `goto`, and `evaluate`, on the tab a call names. The browser's calls name
 * no screen, so they go to the shown tab; a screen's name that screen's tab.
 * Each screen adds `locator` and `frameLocator`, the engine's own queries on
 * it. Also the step helpers both build their members with.
 */

import {
  ConfigurationError,
  customLocator,
  isSecret,
  rejectUnknownOptions,
  resolveNavigationUrl,
  scopeScreen,
  TestError,
  validateJsonValue,
  type EngineApp,
  type EngineStepFactory,
  type JsonValue,
  type LocatorExpression,
  type Screen,
} from '@e2e-dev/core/engine';
import { decodeEvaluation, evaluationDeclaration, localValue, pageFunctionSource } from './evaluation.ts';
import type { BidiBrowser, BidiScreenMembers, FrameScreen } from './fixtures.ts';
import type { BidiSurface } from './surface.ts';

export type PageMembers = Pick<BidiBrowser, 'url' | 'goto' | 'evaluate'>;

type GotoOptions = NonNullable<Parameters<BidiBrowser['goto']>[1]>;

/** The timeout a call's options name, for a step whose budget they may set. */
export function timeoutOption(options: unknown): number | undefined {
  return typeof options === 'object' && options !== null ? (options as { readonly timeout?: number }).timeout : undefined;
}

/** Resolves a URL a test wrote against the app's: relative to `app.url` on the run's port, refused for a scheme the harness refuses. */
export function urlResolver(app: EngineApp): (url: string) => string {
  return (url) => resolveNavigationUrl(url, app.base).url;
}

function requireSelector(method: string, selector: unknown): string {
  if (typeof selector !== 'string' || selector.length === 0) throw new TestError('INVALID_LOCATOR', `${method}() requires a nonempty selector`);
  return selector;
}

/** The page members of `owner` (`context`, or `screen`), which names them in their failures and steps. */
export function pageMembers(surface: BidiSurface, step: EngineStepFactory, resolveUrl: (url: string) => string, owner: 'context' | 'screen'): PageMembers {
  return {
    goto: step<[url: string, options?: GotoOptions], void>(
      { name: `${owner}.goto`, label: (url) => String(url), timeout: (_url, options) => timeoutOption(options) ?? 'test' },
      async (call, url, options) => {
        const api = `${owner}.goto`;
        rejectUnknownOptions(api, options, ['waitUntil', 'timeout']);
        const waitUntil = options?.waitUntil ?? 'load';
        if (waitUntil !== 'load' && waitUntil !== 'domcontentloaded') {
          throw new TestError('INVALID_ARGUMENT', `${api}({ waitUntil }) takes 'load' or 'domcontentloaded' on a bidi() target, not ${JSON.stringify(waitUntil)}`);
        }
        await surface.navigate(resolveUrl(url), waitUntil === 'load' ? 'complete' : 'interactive', call, api);
      },
    ),
    url: step({ name: `${owner}.url` }, async (call) => await surface.currentUrl(surface.tabFor(call), call)),
    evaluate: step({ name: `${owner}.evaluate` }, async (call, fn: string | ((arg?: never) => JsonValue | Promise<JsonValue>), arg?: JsonValue): Promise<JsonValue> => {
      const api = `${owner}.evaluate`;
      if (typeof fn !== 'string' && typeof fn !== 'function') throw new TestError('INVALID_ARGUMENT', `${api} takes a function or a string expression`);
      if (holdsSecret(arg)) throw new ConfigurationError('POLICY_DENIED', `${api} cannot take a secret as its argument: fill it into a field with locator.fill`);
      const source = typeof fn === 'string' ? fn : pageFunctionSource(fn);
      validateJsonValue(arg, 'evaluate argument');
      const declaration = evaluationDeclaration(source, arg !== undefined);
      const report = await surface.evaluate(surface.tabFor(call), declaration, localValue(arg), call, api);
      return decodeEvaluation(report) as JsonValue;
    }) as PageMembers['evaluate'],
  };
}

/** `extend().screen`: the page members of one screen, on that screen's tab whichever one is shown, and its selector queries. */
export function screenMembers(surface: BidiSurface, screen: Screen, step: EngineStepFactory, resolveUrl: (url: string) => string): BidiScreenMembers {
  return {
    ...pageMembers(surface, step, resolveUrl, 'screen'),
    locator: (selector) => customLocator(screen, { kind: 'custom', type: 'selector', value: requireSelector('screen.locator', selector) }),
    frameLocator: (selector) => frameScreen(screen, [requireSelector('screen.frameLocator', selector)]),
  };
}

/**
 * The scope for the innermost of `frames` (outermost first). Every query and
 * both escape hatches compile through the same `frame` chain, so a `locator`
 * inside it resolves against the innermost document.
 */
function frameScreen(screen: Screen, frames: readonly string[]): FrameScreen {
  const wrap = (expression: LocatorExpression): LocatorExpression => frames.reduceRight<LocatorExpression>((source, selector) => ({ kind: 'custom', type: 'frame', value: selector, source }), expression);
  const scoped = scopeScreen(screen, (expression) => {
    const wrapped = wrap(expression);
    // `frames` is never empty, so the outermost part is a frame node.
    if (wrapped.kind !== 'custom') throw new TestError('INVALID_LOCATOR', 'frameLocator() requires a selector');
    return wrapped;
  });
  return Object.assign(scoped, {
    locator: (selector: string) => customLocator(scoped, { kind: 'custom', type: 'selector', value: requireSelector('locator', selector) }),
    frameLocator: (selector: string) => frameScreen(screen, [...frames, requireSelector('frameLocator', selector)]),
  });
}

/** Whether a value is a secret handle or holds one in an array or a plain object, at any depth. */
function holdsSecret(value: unknown, seen = new Set<unknown>()): boolean {
  if (isSecret(value)) return true;
  if (typeof value !== 'object' || value === null || seen.has(value)) return false;
  seen.add(value);
  return (Array.isArray(value) ? value : Object.values(value)).some((item) => holdsSecret(item, seen));
}

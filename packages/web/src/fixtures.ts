/** The fixtures a `web()` target contributes, as types only. */

import type { App, JsonValue, Locator, WindowContext, WindowScreen } from '@e2e-dev/core';
import type { Browser } from './browser.ts';
import type { GotoOptions } from './page-members.ts';

/** `app` on a web target. A `web()` target always declares `app.url`, so `baseUrl` is always set. */
export interface WebApp extends App {
  /** The target's `app.url` with the run's port and no trailing slash: `${app.baseUrl}/api/users`. */
  readonly baseUrl: string;
}

/**
 * One tab of a web target. Every call goes to this tab, whichever one is
 * active, and none of them makes it the active one.
 */
export interface WebScreen extends WindowScreen {
  /** Returns the tab's current URL. */
  url(): Promise<string>;
  /** Navigates the tab to an allowed URL, as `browser.goto` navigates the active one. */
  goto(url: string, options?: GotoOptions): Promise<void>;
  /**
   * Creates a web-only CSS or XPath locator on this tab. With `within`, the
   * selector runs from each element that locator matches.
   */
  locator(selector: string, options?: { within?: Locator }): Locator;
  /** Evaluates trusted test code in the tab's page: a function, or a string expression whose value is returned, called first if it is a function. */
  evaluate<T extends JsonValue>(fn: string | (() => T | Promise<T>)): Promise<T>;
  /** Evaluates trusted test code with one required JSON-safe argument. */
  evaluate<T extends JsonValue, Arg extends JsonValue>(fn: string | ((arg: Arg) => T | Promise<T>), arg: Arg): Promise<T>;
}

/** The context of a web target: one browser context, and its tabs as screens. */
export interface WebContext extends WindowContext<WebScreen> {
  /** Opens a blank tab, which becomes neither the active one nor `screen`. */
  newScreen(): Promise<WebScreen>;
}

/**
 * What a session on a `web()` target holds beside the core fixtures: the
 * `browser` fixture, `app` with its `baseUrl` always set, and `context` and
 * `screen` with what a tab adds.
 */
export interface WebFixtures {
  readonly browser: Browser;
  readonly app: WebApp;
  readonly context: WebContext;
  readonly screen: WebScreen;
}

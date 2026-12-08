---
'@e2e-dev/electron': patch
'@e2e-dev/core': patch
'@e2e-dev/bidi': patch
'@e2e-dev/dom': patch
'@e2e-dev/web': patch
---

`@e2e-dev/electron` reads a window with the in-page reader `web()` and `bidi()` use, so an Electron window has the roles, names, and values a web page has, except inside iframes, which Electron still does not enter. To read, the engine runs its scripts in the page's own world, beside the app's.

Observations and locators can change for an existing test, and a recording made before this change can miss on replay: record again a test that then fails as `REPLAY_STALE` under `cache.strict`.

- Roles and names follow the web engines' rules where Chromium's accessibility tree named a node differently.
- A locator finds content behind a modal dialog or under `inert`; acting on it is still refused.
- A text query answers with the element that holds the text, not the control around it, and no longer matches text that sits beside other elements with no element of its own.
- A role set through `ElementInternals` is not read.
- A control in a declarative closed shadow root (`<template shadowrootmode="closed">`) is not read, as on `web()`.
- `electron.locator()` also searches a closed shadow root a script attached.
- Matches come in document order, also for an element `aria-owns` names; a shadow host's own children come before its shadow tree, for a CSS selector as for a role query.
- A `display: none` checkbox or radio is hidden, also when its label draws it; one with no size that a visible label draws still reads as shown.
- A locator fails, rather than answer from a partial read, in a window with more than 50,000 elements.
- An observation lists up to 3,000 nodes, down from 5,000.
- A page script that replaces a built-in the reader calls, such as `Element.prototype.matches`, can make a password field read as a plain one, value included, as on `web()`.

On every web engine, the level a node reads follows Playwright's role selector: a heading tag's level wins over its `aria-level` (`<h2 aria-level="3">` is level 2), a list item, row, or tree item has the level its `aria-level` states, and a `role="heading"` element with no `aria-level` has no level. The observation shows it, and on `bidi()` and `electron()` a role query's `level` matches it.

On `bidi()`:

- A role query no longer matches a control under `aria-hidden`.
- A role query finds a checkbox or radio that has no box and is drawn by its label, which the observation already listed.
- A CSS selector or test id finds an element the observation never lists, such as `<title>`, `<meta>`, or `<col>`.

On every web engine, a control a slot draws under an `aria-hidden` or hidden element of the shadow tree is no longer listed, and a form control named `children` no longer hides the rest of its form.

`@e2e-dev/electron` and `@e2e-dev/bidi` now need `@e2e-dev/core` 0.27.0 or later.

`resolveExpression` in `@e2e-dev/core/engine` takes an `offTree` option: the nodes a role query leaves out though they render.

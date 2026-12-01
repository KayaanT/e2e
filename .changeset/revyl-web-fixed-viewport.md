---
'@e2e-dev/web': patch
'@e2e-dev/revyl': patch
---

A browser provider can declare `fixedViewport: true` when its browsers keep the size their session opened with and refuse a resize. `web()` then leaves the page at that size when `viewport` is unset, and fails config load with `INVALID_CONFIG` for a `viewport` other than `null` or for a `deviceScaleFactor`. `revylBrowsers()` declares it, so on this `@e2e-dev/web` a Revyl web target with a set `viewport` fails at once instead of waiting out the test timeout on a resize Revyl refuses. `viewport: null` keeps working, and an earlier `@e2e-dev/web` still needs it.

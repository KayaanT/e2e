---
'@e2e-dev/web': patch
'@e2e-dev/revyl': patch
---

A browser provider can declare `fixedViewport: true` when its browsers keep the size their session opened with and refuse a resize. `web()` then leaves the page at that size when `viewport` is unset, and fails config load with `INVALID_CONFIG` for a set `viewport`. `revylBrowsers()` declares it, so a Revyl web target no longer needs `viewport: null`, and one with a set `viewport` fails at once instead of waiting out the test timeout on a resize Revyl refuses.

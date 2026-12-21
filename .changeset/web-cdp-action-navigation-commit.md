---
'@e2e-dev/web': patch
---

Fix `tap()`, `click()`, `press()`, and other actions on Chromium that start a navigation waiting for the new page's `DOMContentLoaded`. They now resolve once the navigation commits, as in Playwright, so a tap that opens a streamed page no longer fails with `ACTION_FAILED` while the page's HTML is still arriving.

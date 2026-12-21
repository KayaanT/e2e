---
'@e2e-dev/web': patch
---

Fix `filter({ has })` and `filter({ hasNot })` on Chromium failing with `UNSUPPORTED_CAPABILITY` when both locators come from the same `frameLocator()`. The inner locator now reads inside each match in that frame, as Playwright reads it.

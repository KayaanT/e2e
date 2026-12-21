---
'@e2e-dev/web': patch
---

Fix `fill()`, `focus()`, `screen.keyboard.type()`, and XPath locators in Chromium on pages that replace `window.Document`, as MooTools does. They failed with `ACTION_FAILED` or `INVALID_LOCATOR`.

---
'@e2e-dev/web': patch
---

Fix the first `screen.navigate()` or `app.open()` in Chromium closing the tab when its load wait timed out after the page had loaded its document, which failed every later step with `APP_NOT_OPEN` and left the failure report without its screenshot. The tab now keeps the page, as it does on later navigations.

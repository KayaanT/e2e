---
'@e2e-dev/web': patch
---

Fix `context.clock` on Chromium restarting `performance.now()` in a new document while `Date` kept the time the running clock had run. After a reload, `Date.now()` and `performance.timeOrigin + performance.now()` now agree, as with Playwright's clock.

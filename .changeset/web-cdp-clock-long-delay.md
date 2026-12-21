---
'@e2e-dev/web': patch
---

Fix `context.clock` on Chromium firing a timer whose delay is past 2147483647 ms on `runFor(0)`. Like Playwright's clock, it now treats such a delay as 1 ms.

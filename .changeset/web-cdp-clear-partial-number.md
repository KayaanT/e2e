---
'@e2e-dev/web': patch
---

Fix `locator.clear()` and `locator.fill('')` on Chromium passing without clearing a number input that holds text it cannot parse, such as a lone `-`, which kept the input invalid.

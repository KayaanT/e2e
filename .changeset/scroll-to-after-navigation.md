---
'e2e': patch
'@e2e-dev/core': patch
---

Fix `screen.scrollTo()` on web failing with `LOCATOR_NOT_FOUND: node became stale` when it runs right after a navigation or reload.

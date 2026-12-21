---
'@e2e-dev/electron': patch
---

Fix `EPERM` errors on Windows when `context.storage.clear()` or test teardown deletes app data that Electron's helper processes still hold open.

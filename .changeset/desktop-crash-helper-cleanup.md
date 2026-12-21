---
'@e2e-dev/desktop': patch
---

Fix a desktop app that quits before it shows a window leaving the processes it started running. The end of the test, `app.close()`, and the next `app.open()` now quit them, as they do for an app that is still running.

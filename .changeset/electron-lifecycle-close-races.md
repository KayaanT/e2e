---
'@e2e-dev/electron': patch
---

Fix `app.open()` returning on an app that was still quitting, and `app.evaluate` failing with "the app quit while app.evaluate ran" when its function returned as the app quit.

A click, tap, or key press sent to a window that just closed while the app stays open now fails with `ACTION_FAILED` instead of `APP_NOT_OPEN`.

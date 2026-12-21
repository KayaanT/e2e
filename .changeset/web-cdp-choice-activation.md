---
'@e2e-dev/web': patch
---

Fix `selectOption()` and `setInputFiles()` with file payloads on Chromium running the page's `change` handler without user activation, so a handler that calls `requestFullscreen()` or `window.open()` works as it does after `tap()`.

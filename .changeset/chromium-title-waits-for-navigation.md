---
'@e2e-dev/web': patch
---

Fix `screen.title()` on Chromium reading empty while a navigation commits or a dialog closes. It now waits for the page to settle and fails with `OPERATION_TIMEOUT` if the navigation hangs. Inside a route or dialog handler that holds the page, it still returns `''` instead of waiting on itself.

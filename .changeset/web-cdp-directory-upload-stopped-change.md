---
'@e2e-dev/web': patch
---

Fix `setInputFiles()` with a directory on Chromium failing with `ACTION_FAILED` after a timeout when the app's `change` handler stops the event, although the app received the files.

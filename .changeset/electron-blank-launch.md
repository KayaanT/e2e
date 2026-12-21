---
'@e2e-dev/electron': patch
---

Fix `app.open()` returning on the initial `about:blank` document before the first page loads. If Electron refuses `onDialog('accept')` or `onDialog('dismiss')`, the next step now fails with `ENGINE_FAILURE`.

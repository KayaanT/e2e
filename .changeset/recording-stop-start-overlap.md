---
'e2e': patch
'@e2e-dev/core': patch
---

Fix `screen.startRecording()` starting a second recording on the engine while the previous `screen.stopRecording()` was still finishing. It now fails with `INVALID_ARGUMENT` until the stop resolves.

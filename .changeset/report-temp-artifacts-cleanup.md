---
'@e2e-dev/core': patch
'e2e': patch
---

Add a warning when `dispose()` cannot remove the temporary artifacts directory for a standalone `launch()`. The warning reports the path and filesystem error through `onEvent` or, without a listener, `process.emitWarning()`.

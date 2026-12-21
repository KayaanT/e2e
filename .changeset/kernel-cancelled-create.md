---
'@e2e-dev/kernel': patch
---

Fix `kernel()` leaving a browser running when a run is cancelled or another slot fails while Kernel is still creating it. The browser is now deleted once Kernel returns it, instead of billing until `timeout_seconds`.

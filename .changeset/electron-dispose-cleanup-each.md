---
'@e2e-dev/electron': patch
---

Fix Electron cleanup when a context's user-data directory cannot be deleted. The context's recordings and downloads are still removed, and the runtime's teardown no longer fails again with the same error.

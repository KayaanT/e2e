---
'@e2e-dev/eas': patch
---

Give `expoSimulators()` up to 30 seconds to stop a session when its device request is cancelled, matching the time available to release a granted lease during rollback.

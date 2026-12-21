---
'@e2e-dev/smol': patch
---

Fix `smol()` failing a browser lease with another client's cancellation. When two `launch()` calls wait on a worker slot's first boot and the first one is cancelled, the other now boots the browser again instead of failing.

---
'@e2e-dev/smol': patch
---

Fix `smol()` leaving a warm browser machine running until the worker exits when an attempt is cancelled while `prepare` runs.

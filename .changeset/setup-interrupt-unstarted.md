---
'e2e': patch
---

Fix a Ctrl-C that lands while a worker imports a setup file reporting the setup test as failed with no attempts. The setup test is now skipped as `run interrupted before execution`, like every other test the interrupt kept from starting.

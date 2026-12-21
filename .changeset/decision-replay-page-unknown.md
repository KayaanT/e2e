---
'@e2e-dev/decision': patch
---

Fix `decisionExecutor` telling the model that the last replayed action changed the page on the first decision after a cache handoff, when it had no earlier screen to compare.

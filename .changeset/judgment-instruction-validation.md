---
'@e2e-dev/core': patch
---

`agent.assert`, `agent.waitFor` and `agent.extract` reject an instruction that is not a string, or is empty or only whitespace, with `INVALID_ARGUMENT` before any model call, instead of asking the model to judge it.

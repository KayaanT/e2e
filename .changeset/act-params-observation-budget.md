---
'@e2e-dev/core': patch
---

`agent.act`, and an `agent.assert` that explores or runs on a custom executor, cut a dense screen by the size of the step's `params` as well as its instruction, since the opening message carries both every turn. A step with large params no longer sends a request past `maxInputTokens`.

---
'@e2e-dev/core': patch
---

On Anthropic models, a forced turn that asks `agent.act` for its verdict no longer replays thinking made under the full tool list, which the API can reject with an invalid `signature` error.

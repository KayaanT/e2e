---
'@e2e-dev/core': patch
---

A model call rejected with HTTP 429 now fails as `MODEL_PROVIDER_FAILED` instead of `CONTEXT_OVERFLOW`, whatever its message says. Amazon Bedrock's Converse API sends a throttle as a 429 reading only "Too many tokens, please wait before trying again.", which was taken for an overflow: `act` shrank its history and retried, and `inconclusiveOnOverflow` turned it into `ASSERTION_INCONCLUSIVE`.

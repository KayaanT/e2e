---
'@e2e-dev/core': patch
---

Anthropic's "input length and `max_tokens` exceed context limit" now counts as a context overflow, so `act` shrinks its history and retries instead of failing as `MODEL_PROVIDER_FAILED`. On models before Claude 4.5, Anthropic sends it when the input fits the window but the input plus the requested output tokens do not.

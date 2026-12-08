---
'@e2e-dev/core': patch
---

An answer in a code fence tagged `JSON`, `Json`, or `jsonc` now reads as JSON, like one tagged `json`. Before, such an answer from an executor's `answer()`, or from the model when `agent.extract` has no JSON Schema to send, failed as `MODEL_OUTPUT_INVALID`.

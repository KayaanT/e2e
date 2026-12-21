---
"@e2e-dev/acp": patch
---

Fix an ACP agent step failing with `MODEL_PROVIDER_FAILED` when the previous step's late tool call closed the session while the step read its screen. The step now starts a fresh agent instead.

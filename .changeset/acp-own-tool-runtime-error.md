---
'@e2e-dev/acp': patch
---

Fix ACP executors reusing the agent's session after it ran a tool of its own in a step that ended with a runtime error, such as `STEP_BUDGET_EXHAUSTED`. The next step now starts a fresh agent.

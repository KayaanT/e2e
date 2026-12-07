---
"e2e": patch
"@e2e-dev/core": patch
---

Configured agent tools can now read your project's `services`. Define a tool in `agents.<name>.tools` as a function `({ services }) => defineTool(...)` to call a running service from `agent.act`, such as reading a one-time code from a test inbox. `createAgent` options use `CreateAgentOptions`, so code that passes an `AgentConfig` value to `createAgent` should switch to `CreateAgentOptions`. [Project tools](https://e2e.com/docs/tools#use-a-service-from-a-tool)

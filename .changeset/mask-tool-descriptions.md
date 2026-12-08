---
"@e2e-dev/core": patch
"e2e": patch
"@e2e-dev/acp": patch
---

A registered secret value in a tool's description, or in a `description`, `title` or `$comment` of its input schema, is now masked as `<secret:name>` in what the built-in agent and executors built on `createToolLoopExecutor` send to the model. The ACP executor masks a tool's own description in the list it gives its coding agent. The same texts in an `agent.extract` schema are masked too, for the built-in model and for a custom executor's `answer`. The rest of a tool's definition (its name, field names, allowed and default values, examples, provider options) is still sent as written. An input schema nested too deep to mask now fails the step with `POLICY_DENIED`, naming the tool, before the request. [Where redaction stops](https://e2e.com/docs/reference/security#where-redaction-stops)

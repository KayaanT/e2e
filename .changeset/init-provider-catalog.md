---
'e2e': patch
---

`e2e init` offers Claude Code and Codex for agent steps (`--gateway claude-code`, `--gateway codex`), written as an `@e2e-dev/acp` executor with the adapter it needs. For Vercel AI Gateway and OpenRouter the wizard lists the models the provider serves for agent steps in a searchable picker, and `--model <id>` answers it. The provider list now lives in `providers.json`; the wizard also reads it from GitHub, so a provider added there is offered without a release.

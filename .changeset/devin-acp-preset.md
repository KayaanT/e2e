---
"@e2e-dev/acp": patch
"@e2e-dev/core": patch
---

Run e2e agent steps through Devin CLI with `devin({ model: 'swe' })` or Antigravity CLI with `antigravity()`. For Devin, run `devin auth login` or set `WINDSURF_API_KEY`. For Antigravity, run `agy acp --login`.

The ACP executor falls back to stdio MCP when the agent does not advertise HTTP support. Tool approval requires an MCP tool identity scoped to the current session. e2e redacts `WINDSURF_API_KEY` and `GEMINI_API_KEY` from its output.

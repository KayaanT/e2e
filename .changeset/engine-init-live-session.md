---
'@e2e-dev/core': patch
'e2e': patch
---

`EngineInitInfo.liveSession` tells an engine that its worker serves a live `e2e mcp` session that runs no test, rather than a test run, so it can offer a session what a test must not do, such as attaching to an app the user already has open.

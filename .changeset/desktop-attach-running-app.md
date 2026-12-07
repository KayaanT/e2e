---
'@e2e-dev/desktop': patch
---

`desktop({ attach: true })` lets an `e2e mcp` session work in the copy of a macOS app the user already runs, with their documents and signed-in accounts, and leaves that copy open when the session closes. When no copy runs, the session launches one and quits it at the end, as before. Test runs refuse the option: a test still starts from a copy the engine launched. Windows refuses it too, for now. Needs `e2e` and `@e2e-dev/core` 0.27.0.

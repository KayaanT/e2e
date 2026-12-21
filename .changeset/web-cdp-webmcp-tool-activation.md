---
'@e2e-dev/web': patch
---

Fix `screen.webMcp.callTool()` on Chromium running the tool without user activation, so a tool that calls `window.open()` or `requestFullscreen()` works as it does in Firefox.

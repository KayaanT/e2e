---
'@e2e-dev/web': patch
---

Fix `context.route()` on Chromium failing the next step with `Fetch.fulfillRequest: session detached` when the tab that sent the request closed before the handler called `route.fulfill()`, `route.continue()`, or `route.abort()`. The request is gone, so the decision now resolves and reports nothing, as it does when a navigation cancels the request.

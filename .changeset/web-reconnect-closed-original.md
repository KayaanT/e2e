---
'@e2e-dev/web': patch
---

Fix `reconnectEndpoint` recovery carrying on with a tab that closed mid-reconnect: the original tab closing now fails the call, and a closed background tab is dropped.

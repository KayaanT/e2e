---
'@e2e-dev/web': patch
---

Fix `screen.tree()` timing out, and each traced action waiting about 750 ms with no screen in its trace step, on a Chromium persistent context after a CDP reconnect, until the page loaded a new document. The recovered page now keeps the load state its document already reached.

---
'@e2e-dev/web': patch
---

Fix a page controlled by a service worker hanging on every `fetch()` after the worker updates on Chromium. Chromium restarts the old worker during the update and holds it until it is resumed, which `web()` now does.

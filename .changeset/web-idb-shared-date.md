---
'@e2e-dev/web': patch
---

Fix saved Chromium sessions restoring a Date used twice in one IndexedDB record as two separate objects, which broke `Map` lookups keyed by that Date.

---
'@e2e-dev/dom': patch
'@e2e-dev/web': patch
---

`@e2e-dev/web` reads a page with `@e2e-dev/dom`, a new package it depends on at an exact version. The package is internal to the browser engines; nothing a test or a config uses changes.

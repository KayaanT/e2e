---
'@e2e-dev/dom': patch
'@e2e-dev/web': patch
---

`@e2e-dev/web` builds an observation's tree with the implementation in `@e2e-dev/dom`, which `@e2e-dev/bidi` shares. Nothing a test or a config uses changes.

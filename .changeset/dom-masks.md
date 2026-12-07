---
'@e2e-dev/dom': patch
'@e2e-dev/electron': patch
---

`@e2e-dev/electron` masks a screenshot with the implementation in `@e2e-dev/dom`, which it now depends on at an exact version and shares with `@e2e-dev/bidi`. A masked screenshot on an `electron()` target hides the text caret inside a shadow root that resets inherited styles.

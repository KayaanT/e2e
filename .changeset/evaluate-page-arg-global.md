---
"@e2e-dev/web": patch
---

Fix `screen.evaluate()` hiding a page global named `arg` from the evaluated code, so `screen.evaluate('arg.district')` read the test's argument, or `undefined`, instead of `window.arg`.

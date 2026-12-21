---
'e2e': patch
---

Fix worker-scoped `test.extend()` fixtures that hand a promise to `use()`. Tests now receive the promise itself, as with test-scoped fixtures, instead of what it resolves to, and a test that settles that promise no longer times out before its body starts.

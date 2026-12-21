---
"e2e": patch
---

Report `INVALID_ARGUMENT` instead of `ERROR: [object Object]` when an `afterEach` hook or test-scoped fixture teardown tries to skip a test with `test.skip()` or `test.fixme()`, even if the test is marked `test.fail()`. If the test already skipped without an earlier error, the call stops that hook or teardown without recording an error.

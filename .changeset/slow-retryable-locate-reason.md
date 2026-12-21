---
'e2e': patch
'@e2e-dev/core': patch
---

Fix a locator wait whose slow reads keep failing with a retryable error, such as Electron's on a window with more than 50,000 elements, ending in an `ACTION_FAILED` timeout (`locate timed out`) instead of the reason it kept retrying.

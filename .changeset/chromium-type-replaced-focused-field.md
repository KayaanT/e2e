---
'@e2e-dev/web': patch
---

Fix `locator.pressSequentially()` with a `delay` in Chromium failing with `LOCATOR_NOT_FOUND` ("node became stale") when the app re-renders the focused field while the text is typed, after part of it had landed. Typing now goes on into the copy that holds focus.

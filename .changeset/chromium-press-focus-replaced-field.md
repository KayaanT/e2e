---
'@e2e-dev/web': patch
---

Fix `locator.press()`, `locator.focus()`, and `locator.pressSequentially()` in Chromium failing with `ACTION_FAILED` when the app replaces the field as it takes focus, as an editor built on first focus does. The action now finds the replacement within its timeout and sends the keys to it.

---
'@e2e-dev/web': patch
---

Fix `locator.pressSequentially()` in Chromium refusing a focused `<select>` with `ACTION_FAILED`. The typed text now reaches the listbox or dropdown, which picks the option whose label starts with it, as in Playwright.

---
'@e2e-dev/web': patch
---

Fix `locator.fill()` on Chromium running the `change` handler of a date, time, color, or range input without user activation. A handler that opens a picker with `showPicker()` or another call that needs a user gesture now works, as it does after a person picks the value.

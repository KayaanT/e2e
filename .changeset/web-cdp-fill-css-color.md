---
'@e2e-dev/web': patch
---

Fix `locator.fill()` on Chromium failing with `ACTION_FAILED` for a valid CSS color, such as `rebeccapurple` or `rgb(102, 51, 153)`, on an `<input type="color">`. The input stores the color as hex, as it does with Playwright. A malformed color still fails and leaves the previous color in place.

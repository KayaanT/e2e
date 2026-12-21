---
'@e2e-dev/web': patch
---

Fix `locator.fill()` and `locator.clear()` on Chromium rejecting an input, textarea, or `contenteditable` element that the app moved into the page from a same-origin iframe with "Element is not an <input>, <textarea> or [contenteditable] element". Such a `contenteditable` element inside a `<label>` is now filled itself, not the label's control. `locator.focus()`, `locator.blur()`, and `locator.press()` on such an element now focus or blur it instead of leaving focus where it was, and the agent's `type` with `replace: true` now clears such a field first.

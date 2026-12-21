---
'@e2e-dev/web': patch
---

Fix `screen.keyboard.press('Escape')` during a `screen.mouse` HTML drag on Chromium: the drag is now cancelled, so `screen.mouse.up()` no longer drops the item.

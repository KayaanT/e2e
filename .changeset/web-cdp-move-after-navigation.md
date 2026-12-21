---
'@e2e-dev/web': patch
---

Fix `tap()` and `click()` on Chromium pressing with no `mousemove` first when the pointer rested on the same point before a navigation or reload. A newly loaded page now sees the pointer move to the point before the press, as in a real browser.

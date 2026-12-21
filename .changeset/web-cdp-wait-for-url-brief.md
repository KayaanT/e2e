---
'@e2e-dev/web': patch
---

Fix `screen.waitForURL()` in Chromium missing a URL the tab shows only briefly, such as a page that calls `location.replace()` as it loads or a `pushState()` the app replaces in the same task. Every URL the tab moves to while the wait runs now counts.

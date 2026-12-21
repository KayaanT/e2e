---
'@e2e-dev/web': patch
---

Fix `locator.fill()` and `locator.clear()` on Chromium failing at once on a disabled editor that is not yet `contenteditable`, such as one that loads its draft first. They now wait for the editor to be enabled within the action timeout, as Playwright does.

---
'@e2e-dev/web': patch
---

Fix `dragTo()` on Chromium timing out when the drop target is hidden until the source is pressed. It now presses the source and waits for the target to show.

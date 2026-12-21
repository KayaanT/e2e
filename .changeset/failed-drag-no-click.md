---
'@e2e-dev/web': patch
---

Fix a failed `dragTo()` on Chromium clicking its source when pressing the source covered the drop target. A drag or mouse `longPress()` given up after the press now releases the button without activating what it pressed.

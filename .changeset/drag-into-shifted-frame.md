---
'@e2e-dev/web': patch
---

Fix `dragTo()` on Chromium dropping onto another element when the drag's first move shifts or covers the iframe that holds the target. It now drops on the target where it moved to, and waits for a cover over the frame to go away instead of dropping on the cover.

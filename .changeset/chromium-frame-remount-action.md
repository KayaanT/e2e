---
'@e2e-dev/web': patch
---

Fix `fill()`, `tap()`, and other actions through a `frameLocator()` on Chromium failing at once with `LOCATOR_NOT_FOUND` ("the frame has no document to read yet") when the app re-mounts the iframe as the action starts. The action now waits for the new frame until its timeout.

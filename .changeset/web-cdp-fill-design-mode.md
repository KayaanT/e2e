---
'@e2e-dev/web': patch
---

Fix `locator.fill()` and `locator.clear()` on Chromium failing with `ACTION_FAILED` ("did not keep keyboard focus") on the body of a `designMode` document, such as a rich-text editor in an `about:blank` iframe.

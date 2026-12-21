---
'@e2e-dev/web': patch
---

Fix `click()` and `tap()` on Chromium failing with "another element (html) would receive the click" on a rotated or skewed element whose box centre lies outside the viewport while part of the element is visible. The action now aims at the middle of the element's visible quad, as Playwright does.

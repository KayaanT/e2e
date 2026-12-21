---
'@e2e-dev/web': patch
---

Fix `or()` inside `filter({ has })` on Chromium putting light-DOM matches before earlier matches in a shadow root, so `.first()` there could pick a different element than the same locator outside the filter. The union now keeps document order in both places.

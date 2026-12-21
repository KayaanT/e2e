---
'e2e': patch
---

Fix the `markdown` reporter and failure trace pages listing a screenshot from an earlier test in the same `serial` group as evidence for the test that failed. Each test now lists only its own artifacts and the group's shared ones, such as the video.

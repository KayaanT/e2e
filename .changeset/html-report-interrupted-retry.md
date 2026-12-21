---
'@e2e-dev/html-reporter': patch
---

Fix the HTML report showing a run interruption instead of the failure when a failed test's retry was interrupted. The test list and the test page now open on the attempt that failed, and the interrupted retry stays one tab away.

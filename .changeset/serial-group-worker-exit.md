---
'e2e': patch
---

Fix serial group members reported as skipped or `WORKER_CRASH` after their group already passed, when the worker exited just after reporting the group.

Members now take their result from the group, and the exit still fails the run as a `WORKER_EXIT` run error.

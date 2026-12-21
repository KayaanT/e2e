---
'@e2e-dev/web': patch
---

Fix `context.clock.runFor()` and the other clock calls on Chromium resolving when a page timer throws an error whose message contains "frame was detached". The call now fails with `EVALUATE_FAILED`, as it does for any other timer error.

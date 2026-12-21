---
'e2e': patch
---

Reject `skip`, `platforms`, and `session` on a `describe` nested inside a serial group, matching the other unit-owned options instead of silently skipping or splitting part of the group.

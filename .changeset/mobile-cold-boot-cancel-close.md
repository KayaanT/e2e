---
'@e2e-dev/mobile': patch
---

Fix a cancelled mobile run hiding a device it left held. When a run is cancelled while it boots a named device to learn its id, and the boot's session will not close once the boot lands, the run now reports that session and how to release it.

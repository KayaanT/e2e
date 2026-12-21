---
'@e2e-dev/mobile': patch
---

Fix a device provider recording that only stops on a later retry leaving its video file in the temp directory. When the stop fails both on `stopVideo` and on handle close, the stop run when the next handle opens or the worker is disposed now removes the file it writes.

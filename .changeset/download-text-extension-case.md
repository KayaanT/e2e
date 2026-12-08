---
'@e2e-dev/core': patch
---

A download's extension is matched without regard to case, so a text export a page named `DUMP.TXT` or `Report.CSV` is scanned for secret values like any other `.txt` or `.csv`. It used to be stored as `application/octet-stream` and labelled `incomplete`, leaving a filled secret in the artifact verbatim.

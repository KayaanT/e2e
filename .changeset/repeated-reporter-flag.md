---
'e2e': patch
---

Fix a repeated `--reporter` keeping only its last value on `e2e run`, `e2e explore`, and `e2e merge-reports`.

`--reporter junit --reporter list` now runs both, as `--reporter junit,list` does.

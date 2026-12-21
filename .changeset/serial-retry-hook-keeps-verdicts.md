---
'e2e': patch
---

Fix a serial group retry whose `beforeAll` fails before any member runs: members now keep the verdicts of the earlier attempt instead of all becoming skipped, so the member that failed still fails.

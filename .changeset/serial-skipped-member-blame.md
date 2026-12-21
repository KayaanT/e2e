---
'e2e': patch
'@e2e-dev/html-reporter': patch
---

Fix the Markdown, JUnit, and HTML reports blaming a serial group member for a sibling's failure. A member the group attempt skipped no longer shows that sibling's error or counts the attempt as failed, and a member flaky only through its group's retry says so.

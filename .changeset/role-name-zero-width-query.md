---
'@e2e-dev/web': patch
---

Fix `getByRole()` with a `name` that contains a zero-width space or soft hyphen finding nothing, even when the name is the element's own text. The query name now drops those characters, as the accessible name it matches does.

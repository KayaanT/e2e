---
"@e2e-dev/dom": patch
---

Fix `screen.waitForURL` and browser routes missing URLs when a query or fragment glob follows a dot segment or a literal host. For example, `/api/archive/..?page=*` now matches `/api/?page=2`.

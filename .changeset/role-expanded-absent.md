---
'@e2e-dev/core': patch
'@e2e-dev/desktop': patch
'@e2e-dev/mobile': patch
---

`getByRole(role, { expanded: false })` matches only a collapsed node. A node that cannot expand, such as a plain button, no longer counts as collapsed, as in a browser's role query, so the query stops matching every button on Electron, desktop, and mobile targets.

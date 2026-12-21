---
'@e2e-dev/electron': patch
---

Fix Electron console entries in `app.logs` showing a `Date` as `{}` and a `RegExp`, `Map`, `Set`, DOM node, or `Promise` as a list of its internal properties. These arguments now print as V8 describes them, such as the date string, `/^\d+$/g`, or `Map(1)`.

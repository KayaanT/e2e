---
'@e2e-dev/dom': patch
'@e2e-dev/web': patch
'@e2e-dev/electron': patch
---

Fix `getByLabel()` finding nothing, and form fields losing their `<label>` names in `screen.tree()` and `getByRole()`, on pages that replace `window.Document`, as MooTools does.

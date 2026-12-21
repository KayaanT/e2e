---
"@e2e-dev/dom": patch
"@e2e-dev/web": patch
---

Fix a native `<option>` with a `label` attribute being named by its text, so `getByRole('option', 'Compact layout')` and `screen.tree()` now name `<option label="Compact layout">Compact</option>` by its label, as Chromium and Playwright do.

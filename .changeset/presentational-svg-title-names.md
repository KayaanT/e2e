---
"@e2e-dev/dom": patch
"@e2e-dev/web": patch
---

Fix a button or link that holds an `<svg role="presentation">` or `<svg role="none">` taking the icon's `<title>` into its name, and any svg's `<desc>` text, so `getByRole('button', 'Bookmark guide')`, `toHaveAccessibleName()`, and `screen.tree()` now read `<button><svg role="presentation"><title>Star icon</title></svg>Bookmark guide</button>` as Chromium does.

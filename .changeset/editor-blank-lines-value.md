---
"@e2e-dev/dom": patch
"@e2e-dev/web": patch
---

Fix `inputValue()` and `toHaveValue` reading a `contenteditable` editor as empty after a user presses Enter in it. The blank lines it renders are now part of its value, as `innerText` reads them; an editor holding only the `<p><br></p>` of an empty line still reads `''`.

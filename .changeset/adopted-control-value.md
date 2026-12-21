---
"@e2e-dev/dom": patch
"@e2e-dev/web": patch
---

Fix `toHaveValue`, `inputValue()`, `toBeChecked`, and `isChecked()` reading an `<input>`, `<select>`, or `<option>` moved into the page from a same-origin iframe as empty or unchecked. Such a control keeps the iframe's prototypes, and its value and checked state are now read like any other control's.

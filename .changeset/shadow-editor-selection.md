---
'@e2e-dev/dom': patch
'@e2e-dev/web': patch
---

Fix `screen.tree()` leaving out `selection="..."` for a focused `contenteditable` editor inside a shadow root, such as a web component's rich text field.

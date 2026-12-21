---
"@e2e-dev/electron": patch
---

Send touch input for `longPress()`, `dragTo()`, `swipe()`, `check()`, `uncheck()`, `screen.swipe()`, file-chooser taps in `setInputFiles()`, and agent long presses, drags, and swipes with `electron({ touchscreen: true })`.

Touch actions on an element wait for it to stop moving. A touch `swipe()` can coast past `distance`, and a `distance` above `0.65` splits into equal drags that each take `duration`. A touch `dragTo()` sends touch events rather than HTML drag and drop (`draggable="true"`).

See [touchscreen](https://e2e.com/docs/reference/electron#touchscreen).

---
"@e2e-dev/web": patch
---

Fix `screen.evaluate()` failing with `INVALID_ARGUMENT` when it returns a plain object created in a same-origin iframe, such as `screen.evaluate('frames[0].draft')`.

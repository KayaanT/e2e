---
"@e2e-dev/web": patch
---

Fix Chromium `app.errors` and `screen.errors` folding an error name with a space that the error's class supplies, such as `get name() { return 'Media Error'; }`, into the message. The entry now has `name: 'Media Error'` and `message: 'Audio disconnected'` instead of an empty name.

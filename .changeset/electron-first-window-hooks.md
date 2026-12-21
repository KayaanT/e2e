---
'@e2e-dev/electron': patch
---

Fix `app.open()` hanging on startup dialogs, and locators missing closed shadow roots created by the first script, in apps launched with `appPath`. Packaged apps launched without `appPath` are unchanged. Traces also capture Chromium messages from the initial page load.

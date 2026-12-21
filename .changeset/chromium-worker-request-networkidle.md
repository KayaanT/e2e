---
"@e2e-dev/web": patch
---

Fix `screen.navigate(url, { waitUntil: 'networkidle' })` on Chromium finishing while a dedicated `Worker` still has a request in flight.

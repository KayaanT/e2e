---
"@e2e-dev/dom": patch
---

Fix `route`, `screen.waitForURL`, and the other URL glob matchers missing a URL when a wildcard host spells out the default port. For example, `http://*.test:80/**` now matches `http://app.test/home`.

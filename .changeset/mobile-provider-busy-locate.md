---
'@e2e-dev/mobile': patch
---

A snapshot that a device provider such as Revyl answers with 502, 503, or 504 after its client's own retries, or that cannot reach the provider, is now taken again each second while the operation's time allows. A locate or `expect` wait no longer fails on the first such answer, and when the provider stays busy past the time, the read fails with the provider's status. A busy read never counts as an empty screen, so an absence assertion cannot pass on one. Other provider failures, a 500 included, fail the read as before.

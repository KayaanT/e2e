---
'@e2e-dev/mobile': patch
---

A locate or `expect` wait now keeps polling while a device provider such as Revyl answers a snapshot with 502, 503, or 504 after its client's own retries, or cannot be reached. The wait matches nothing on that read and asks again until its deadline; one that runs out still fails with the provider's status. Other provider failures, a 500 included, fail the read as before.

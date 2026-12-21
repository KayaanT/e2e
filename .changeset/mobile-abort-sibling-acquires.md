---
'@e2e-dev/mobile': patch
---

Fix `DeviceProvider` runs that kept waiting for queued devices after another slot failed. The run now cancels pending requests, releases late leases and reports cleanup failures alongside the original error.

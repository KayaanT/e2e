---
'e2e': patch
'@e2e-dev/core': patch
---

A video file an engine returns from `stopVideo`, and a file an engine fixture registers with `attachArtifact`, must be under the attempt's artifact directory. A path that is absolute or has a `..` that climbs above that directory now fails with `ENGINE_FAILURE`, and so does a `stopVideo` or `screenshot` answer from an engine server that is not the shape the protocol names.

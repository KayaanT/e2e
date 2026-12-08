---
'@e2e-dev/mobile': patch
---

An iOS screen read through the accessibility service, as Revyl's simulators report it, now has a screen title: its first drawn heading when that heading starts in the top third of the screen, since that tree has no navigation bar. The replay cache anchors a step on `<bundle id> / <screen title>` there too, so a step recorded on Settings > General no longer replays from another Settings screen. Trees from XCTest are unchanged. A Revyl iOS recording made before this was anchored on the bundle id alone, so it misses once with `wrong-context` and is recorded again in `read-write` mode; under `--strict-cache` it fails with `REPLAY_STALE` until it is recorded again.

---
'@e2e-dev/mobile': patch
---

An iOS screen read through the accessibility service, as Revyl's simulators report it, now has a screen title: the first heading in the top third of the screen, since that tree has no navigation bar. The replay cache anchors a step on `<bundle id> / <screen title>` there too, so a step recorded on Settings > General no longer replays from another Settings screen. Trees from XCTest are unchanged.

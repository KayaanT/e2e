---
'@e2e-dev/mobile': patch
---

Fix cached `agent.act()` steps missing with `wrong-context` on every build whose bundle id differs from the recorded one. With `app.identity` set, a device location now names the app under test by that identity instead of its bundle id, so one recording replays across build flavors such as `com.example.app.dev` and `com.example.app.pr123`.

Recordings of a target whose `app.identity` differs from its bundle id miss once and are recorded again. Targets without `app.identity` are unchanged.

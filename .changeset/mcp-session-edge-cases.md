---
'@e2e-dev/core': patch
'e2e': patch
---

`e2e mcp` starts a shared app command again for the next session after any exit past readiness (exit code `0` included, ending what is left of its process group on macOS and Linux, as in `e2e run`): before, every session opened after the exit landed on an empty page until all the open sessions had closed. Sessions that were already open are not restarted (close and reopen them to hold the restarted command). Unexpected exits are logged as a warning in `e2e mcp` and reported through `onNotice` on standalone hosts (`openHost`), quoting the command's recent output when the command sets `log`.

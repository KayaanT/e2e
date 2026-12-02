---
'@e2e-dev/revyl': patch
---

`revylDesktop()` from the new `@e2e-dev/revyl/desktop` entry runs the desktop engine on a Revyl Mac computer, set up with the project's engine versions and its `appPath` build. Without `computer`, each run creates a Mac and stops it at the end, which deletes it. With the id or name of a persistent computer, a running one is used and left running, and a stopped one is started for the run and stopped again after it, keeping its disk. The engine on the Mac gets the Mac's own environment: the runner's environment, secrets included, is not sent to it. `e2e doctor` checks `REVYL_API_KEY` and the persistent computer's state without starting a computer.

`REVYL_API_URL` is now checked for `revyl()`, `revylBrowsers()`, and `revylDesktop()` alike, before the API key is sent anywhere. It must use `https`, except plain `http` to `localhost`, `127.0.0.1`, or `[::1]`, and must not carry credentials, a query, or a fragment. A run with any other value now fails when it starts, naming the rule.

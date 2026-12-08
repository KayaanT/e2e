---
'e2e': patch
---

Harden subscription sign-in and token refresh. `e2e login` keeps waiting when its local callback receives a request it can't parse, and strips terminal control characters from what a provider sends before printing it. Token requests refuse a redirect instead of following it. `opencodeConsole()` sends its login only over `https:` to `opencode.ai`. A refreshed login the credentials file can't save stays in use for the rest of the process instead of being lost, and models that read `E2E_OAUTH_CREDENTIALS` in one process share one refresh.

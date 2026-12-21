---
'@e2e-dev/web': patch
---

Fix `getByRole()` with `exact: false` on Chromium missing names whose upper case differs in length or letter, such as `STRASSE` for "Straße" or `IŞIK` for "ışık". The substring match now compares upper-cased text, as Playwright does.

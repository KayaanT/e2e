---
'e2e': patch
---

Fix `toMatchObject` accepting `null`, a plain object or another wrong value for a boxed number or boolean, `URLSearchParams`, `Headers`, `FormData` or a `Date` from another realm in the expected object. These now compare as `toEqual` compares them when they have no enumerable keys.

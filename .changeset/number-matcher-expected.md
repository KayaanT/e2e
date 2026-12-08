---
'e2e': patch
---

`toBeGreaterThan`, `toBeLessThan` and their `OrEqual` forms, `toBeCloseTo`, `toHaveLength` and locator `toHaveCount` now refuse an expected value of the wrong type with `INVALID_ARGUMENT`, negated too: the four ordering matchers take a number or bigint, `toBeCloseTo` a number, and `toHaveLength` and `toHaveCount` a non-negative integer. Before, an `undefined` bound, such as a missing config value, made every negated form pass, and the positive form under `expect.poll` retried it until its timeout.

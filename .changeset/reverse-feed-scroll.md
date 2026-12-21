---
'@e2e-dev/web': patch
---

Fix `screen.scrollUntilVisible()` and viewport swipes taking a step of the viewport's size, and skipping entries, in a scroll container that rests at its starting edge with its content toward negative offsets, such as a `flex-direction: column-reverse` feed or a `writing-mode: vertical-rl` pane.

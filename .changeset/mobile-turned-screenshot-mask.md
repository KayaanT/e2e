---
'@e2e-dev/mobile': patch
---

Mask secure fields on a screenshot that comes back turned 90 degrees from the screen, as an iOS simulator's capture can in landscape. The masks were painted in landscape coordinates onto the portrait image, which left the field visible. Nothing reports which way the image is turned, so each field is covered at both turns.

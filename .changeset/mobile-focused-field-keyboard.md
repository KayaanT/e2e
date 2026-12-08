---
"@e2e-dev/mobile": patch
---

Add `device.keyboard.type(text)` and `device.keyboard.press(key)` to type into the focused field without a locator, and accept `Backspace` in `press` on iOS and Android, on a field's locator and on the focused field. On a locator, `Backspace` fails with `UNSUPPORTED_CAPABILITY` when the control is not an enabled, editable text field (an unclassified iOS element included). `device.keyboard.press` checks no field and deletes from whatever holds focus. On an Android device leased from BrowserStack, TestMu AI, or Revyl, both fail. On Revyl iOS, typing into the focused field already failed, so `Backspace` fails there too. A locator's `press` now also taps an unfocused search field, editable combo box, or unclassified iOS field that `fill` accepts (Compose Multiplatform, Flutter) before any key, as it did for a text field. Other named keys, such as `Tab`, and modifiers still fail with `UNSUPPORTED_CAPABILITY`.

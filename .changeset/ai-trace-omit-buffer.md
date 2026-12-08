---
'@e2e-dev/core': patch
---

`--ai-trace` replaces a Node `Buffer` with the `[binary N bytes omitted]` note, as it already did for `Uint8Array` and `ArrayBuffer`: in a model call's output (a custom tool's result, provider metadata), and in the JSON copies the AI SDK keeps of a tool result (`{ type: 'Buffer', data: [...] }` in the step's response messages and the next request's prompt). A `Buffer` was written as an array of its bytes, which secret redaction does not read. The model itself still receives those bytes; see #2597.

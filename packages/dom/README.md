# @e2e-dev/dom

Internal to the [`e2e`](https://www.npmjs.com/package/e2e) browser engines. It
holds the code `@e2e-dev/web`, `@e2e-dev/bidi`, and `@e2e-dev/electron` share
for a DOM: the function that reads a page, the types of what it returns, the
code that builds a tree from it, and the screenshot masks.

Do not depend on it. It has no documented API and no stability promise; any
release can change or remove anything. An engine depends on one exact version
of it, and installing the engine installs that version.

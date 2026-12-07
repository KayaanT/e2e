---
'@e2e-dev/web': patch
---

`getByPlaceholder` on a `web()` target now compares a string after whitespace normalization, as the other engines and `getByLabel` do: `getByPlaceholder('Search products')` matches `placeholder="Search  products"`, and `getByPlaceholder('Email')` matches `placeholder="Email "`. Exact stays whole and case-sensitive, `{ exact: false }` uses Unicode `iu` case folding, and a `RegExp` still tests the raw `placeholder` attribute as before. [getByPlaceholder](https://e2e.com/docs/reference/screen#getbyplaceholder)

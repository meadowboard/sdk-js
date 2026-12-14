# How the client is generated

The API contract lives in [`specs/`](https://github.com/meadowboard/server/tree/main/specs) in `meadowboard/server` and is released on `specs-vX.Y.Z` tags. `SPECS_VERSION` pins the specs release (or commit) this SDK is built from.

`src/gen/schema.ts` is generated with [openapi-typescript](https://openapi-ts.dev). Never edit it by hand.

```sh
pnpm generate          # fetch the pinned specs and regenerate src/gen
pnpm check-generated   # fail if src/gen is out of date (runs in CI)
pnpm test
```

An hourly `regenerate` workflow checks `meadowboard/server` for a newer `specs-v*` release. When it finds one, it opens a pull request from `specs/update` that bumps `SPECS_VERSION` and regenerates the types, and reports CI on it. It can also be run by hand from the Actions tab, optionally with a specific version. To do it locally, change `SPECS_VERSION`, run `pnpm generate` and commit the result.


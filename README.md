# @meadowboard/sdk

TypeScript SDK for the Meadowboard API, generated from the published specs.

Meadowboard is an open-source, agent-native project tracker: agents and apps work through one public API and MCP, and people supervise in a fast, accessible, local-first web client.

> **Pre-alpha.** The API is a draft and will change. Not for production.

## Install

```sh
npm install @meadowboard/sdk
```

Works in Node.js 20+, Deno, Bun and browsers. The only runtime dependency is [openapi-fetch](https://github.com/openapi-ts/openapi-typescript/tree/main/packages/openapi-fetch).

## Use

```ts
import { createClient, MeadowboardProblem, unwrap } from "@meadowboard/sdk";

const mb = createClient({
  baseUrl: "https://example.meadowboard.com/v1",
  token: process.env.MEADOWBOARD_TOKEN, // or a function returning a fresh token
  userAgent: "triage-bot/1.0 meadowboard-sdk-js",
});

try {
  const item = unwrap(await mb.GET("/items/{itemId}", { params: { path: { itemId } } }));
  console.log(item.title);
} catch (e) {
  if (e instanceof MeadowboardProblem && e.reasonKey === "item.not_found") {
    // handle a missing item
  } else throw e;
}
```

Paths, parameters and bodies are type-checked against the OpenAPI document. Schema types are exported as `Schemas`, for example `Schemas["Item"]`.

## How the client is generated

The API contract lives in [`specs/`](https://github.com/meadowboard/server/tree/main/specs) in `meadowboard/server` and is released on `specs-vX.Y.Z` tags. `SPECS_VERSION` pins the specs release (or commit) this SDK is built from.

`src/gen/schema.ts` is generated with [openapi-typescript](https://openapi-ts.dev). Never edit it by hand.

```sh
pnpm generate          # fetch the pinned specs and regenerate src/gen
pnpm check-generated   # fail if src/gen is out of date (runs in CI)
pnpm test
```

When `meadowboard/server` publishes a specs release, the `regenerate` workflow opens a pull request that bumps `SPECS_VERSION` and regenerates the types (`specs/release` branch). Unreleased spec changes on the server's `main` branch arrive as one rolling pull request from `specs/next`. To do it by hand, change `SPECS_VERSION`, run `pnpm generate` and commit the result, or run the `regenerate` workflow from the Actions tab.

## License

Apache License 2.0.

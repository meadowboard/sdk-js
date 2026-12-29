<p align="center">
  <a href="https://meadowboard.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/meadowboard/.github/main/profile/meadowboard-logo-dark.svg">
      <img src="https://raw.githubusercontent.com/meadowboard/.github/main/profile/meadowboard-logo-light.svg" alt="Meadowboard" width="300">
    </picture>
  </a>
</p>

<p align="center">
  <strong>The TypeScript SDK for Meadowboard.</strong> A typed client generated from the specs, with helpers for<br>
  mutations, the event feed, webhooks, OAuth and two-way sync with other trackers.
</p>

<p align="center">
  <a href="#readme"><img src="https://img.shields.io/badge/status-pre--release-c2410c" alt="Status: pre-release"></a>
  <a href="https://github.com/meadowboard/sdk-js/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/meadowboard/sdk-js/ci.yml?branch=main&label=CI" alt="CI"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/npm-not%20published%20yet-lightgrey" alt="npm: not published yet"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="License: Apache-2.0"></a>
</p>

<p align="center">
  <a href="https://meadowboard.com">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/guide.md">Guide</a> ·
  <a href="#contributing">Contributing</a> ·
  <a href="SECURITY.md">Security</a>
</p>

> [!WARNING]
> **Meadowboard isn't stable yet.** There is no supported release, and the API, the data model and everything built on them can still change in breaking ways from one commit to the next. Please don't trust it with work you can't afford to lose. Trying it out and telling us what breaks is very welcome.

## What's in here

Meadowboard is an open-source project tracker built for teams where coding agents do much of the work. Agents and apps go through one public API and an MCP server, and people supervise in a local-first web client. This SDK is how a TypeScript program, an agent or an app, talks to that API. It runs in Node.js 22+, Deno, Bun and browsers, and its only runtime dependency is [openapi-fetch](https://github.com/openapi-ts/openapi-typescript/tree/main/packages/openapi-fetch).

| Import | What it does |
|---|---|
| `@meadowboard/sdk` | The client, with paths and bodies type-checked against the OpenAPI document, plus `mutate` and `propose`, `EventFeed`, webhook verification and OAuth |
| `@meadowboard/sdk/extsync` | Keeps items and issues in another tracker, such as GitHub or Forgejo, in sync in both directions |
| `@meadowboard/sdk/devlinks` | Links pull requests, branches and commits on a code forge to the items they name |
| `@meadowboard/sdk/apptools` | Answers calls of an app's MCP tools, with the caller's own access |

## Quick start

The package isn't on npm yet. Until it is, build it from source and install it from the folder:

```sh
git clone https://github.com/meadowboard/sdk-js.git
cd sdk-js && pnpm install && pnpm build && cd ..
npm install ./sdk-js     # in your own project
```

```ts
import { createClient, MeadowboardProblem, unwrap } from "@meadowboard/sdk";

const mb = createClient({
  baseUrl: "https://example.meadowboard.com/v1",
  token: process.env.MEADOWBOARD_TOKEN, // or a function returning a fresh token
  userAgent: "triage-bot/1.0 meadowboard-sdk-js",
});

try {
  const { item } = unwrap(await mb.GET("/items/{itemId}", { params: { path: { itemId } } }));
  console.log(item.title);
} catch (e) {
  if (e instanceof MeadowboardProblem && e.reasonKey === "item.not_found") {
    // handle a missing item
  } else throw e;
}
```

Errors are `MeadowboardProblem`: match on `reasonKey`, and include `requestId` in bug reports so operators can find the request in the server logs (the error message already contains it). Schema types are exported as `Schemas`, for example `Schemas["Item"]`, and `paginate` iterates over every item of a paginated list.

Where to go next:

- **[The guide](docs/guide.md)**: events, mutations, proposals, tracker sync, forge links and webhooks, each with a short example.
- **[`examples/`](https://github.com/meadowboard/sdk-js/tree/main/examples)**: complete programs, from listing items to an installable app.
- **API reference**: every export has TSDoc comments, so your editor shows them on hover. `pnpm run api-docs` builds the full reference into `docs/api/`.

## Development

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm generate          # fetch the pinned specs and regenerate src/gen
pnpm check-generated   # fail if src/gen is out of date (runs in CI)
```

`src/gen` is generated from the specs release pinned in `SPECS_VERSION`, so never edit it by hand. A workflow opens a pull request whenever a new specs release appears; [docs/generating.md](docs/generating.md) explains how.

## Contributing

You don't need anyone's permission to start. Some good ways in:

- **Report something.** A bug, a type that's wrong or too loose, an example that doesn't run: [open an issue](https://github.com/meadowboard/sdk-js/issues/new). Security problems go through [SECURITY.md](SECURITY.md) instead, never a public issue.
- **Fix something.** Small pull requests get reviewed fastest. For anything bigger, open an issue first so we can agree on the approach. Behaviour the API defines changes in the [specs](https://github.com/meadowboard/server/tree/main/specs) first, and reaches this SDK through regeneration.
- **Add an example.** A short program that solves a real problem helps the next person more than another paragraph here.

Before your first pull request, read [CONTRIBUTING.md](CONTRIBUTING.md). Two things matter from the start: every commit is signed off under the [DCO](https://developercertificate.org/) (`git commit -s`) and [signed](CONTRIBUTING.md#signed-commits) with a GPG or SSH key so GitHub shows it as Verified, and [AGENTS.md](AGENTS.md) holds the architecture rules, which apply to people and coding agents alike. Everyone taking part follows the [code of conduct](https://github.com/meadowboard/.github/blob/main/CODE_OF_CONDUCT.md).

## License

[Apache License 2.0](LICENSE). Every feature is open source; nothing is held back for a paid edition.

---

<sub>Meadowboard lives in several repositories: <a href="https://github.com/meadowboard/server">server</a> · <a href="https://github.com/meadowboard/web">web</a> · <a href="https://github.com/meadowboard/sdk-go">sdk-go</a> · <b>sdk-js</b> · <a href="https://github.com/meadowboard/app-github">app-github</a> · <a href="https://github.com/meadowboard/app-forgejo">app-forgejo</a> · <a href="https://github.com/meadowboard/app-triage">app-triage</a></sub>

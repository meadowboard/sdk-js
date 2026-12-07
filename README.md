# @meadowboard/sdk

TypeScript SDK for the Meadowboard API, generated from the published specs.

Meadowboard is an open-source, agent-native project tracker: agents and apps work through one public API and MCP, and people supervise in a fast, accessible, local-first web client.

> **Pre-alpha.** The API is a draft and will change. Not for production.

## Install

```sh
npm install @meadowboard/sdk
```

Works in Node.js 22+, Deno, Bun and browsers. The only runtime dependency is [openapi-fetch](https://github.com/openapi-ts/openapi-typescript/tree/main/packages/openapi-fetch).

## Use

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

Errors are `MeadowboardProblem`: match on `reasonKey`, and include `requestId` in bug reports so operators can find the request in the server logs (the error message already contains it).

Paths, parameters and bodies are type-checked against the OpenAPI document. Schema types are exported as `Schemas`, for example `Schemas["Item"]`. `paginate` iterates over every item of a paginated list, following `next_cursor`. `EventFeed` follows the event feed and the OAuth helpers authenticate agents and apps; see [`examples/`](https://github.com/meadowboard/sdk-js/tree/main/examples) for runnable programs.

### Events

`EventFeed` follows the event feed. `isKnownEvent` narrows an event so its payload is typed by its `type`:

```ts
import { EventFeed, isKnownEvent } from "@meadowboard/sdk";

const feed = new EventFeed(mb, { after: savedCursor });
for await (const ev of feed) {
  if (!isKnownEvent(ev)) continue; // a newer server can send types this SDK does not know
  if (ev.type === "item.updated" && ev.payload.changes.title) {
    console.log(`renamed to ${ev.payload.changes.title.to}`);
  }
  await save(feed.cursor);
}
```

### Mutations

Every change is a named mutation. `mutate` type-checks the args against the specs and retries safely:

```ts
import { mutate } from "@meadowboard/sdk";

const result = await mutate(mb, "setStatus", { item_id, status_id }, { baseItemVersion: item.version });
if (result.status === "proposed") {
  // a person will review the change
}
```

`mutationCatalog` lists each mutation's version, required scopes and events.

To ask a person to review a change instead of applying it, `propose` wraps the mutation in a `createProposal` (the token needs `items:propose`):

```ts
import { propose } from "@meadowboard/sdk";

await propose(mb, "linkItems", { from_item_id, to_item_id, kind: "duplicates" }, {
  rationale: "Same crash and stack trace as #12.",
});
```

### Syncing with an external tracker

`@meadowboard/sdk/extsync` keeps items in sync with issues in another tracker, such as GitHub or Forgejo, in both directions. Supply a `Tracker` (the tracker's API), a `Store` (where links between items and issues are kept) and `Messages` (the text written on either side), and a `Syncer` does the rest:

```ts
import { MemoryStore, Syncer } from "@meadowboard/sdk/extsync";

const syncer = new Syncer({
  client: mb,
  tracker, // implements issue, createIssue, updateIssue and addComment
  store: new MemoryStore(), // use durable storage in production
  messages,
  routes: [{ projectId, container: "acme/app", importIssues: true }],
  app: "com.example.tracker",
});
void syncer.run(signal); // pushes Meadowboard's changes to the tracker
// From a verified tracker webhook:
void syncer.issueChanged("acme/app#12");
```

Meadowboard's changes are pushed to the issue. The tracker's changes come back as proposals for a person to review, and new open issues as proposed items when the route sets `importIssues`. Comments are copied both ways. Statuses map through their category: done and cancelled items are closed issues.

### Linking pull requests, branches and commits

`@meadowboard/sdk/devlinks` links pull requests, branches and commits on a code forge, such as GitHub or Forgejo, to the items they name, as `MDW-12` does in `feature/mdw-12-login`. Report what the forge tells you; when a merged pull request says it closes an item ("Fixes MDW-12"), the `Linker` proposes moving the item to done, with the pull request as evidence:

```ts
import { Linker } from "@meadowboard/sdk/devlinks";

const linker = new Linker({
  client: mb, // a token with items:read, projects:read and items:propose
  store, // implements putDevLink and devLinks
  messages: { mergedRationale: (pr) => `Merged in ${pr.url}.` },
});
// From verified forge webhooks:
await linker.pullRequest({ repository: "acme/app", number: 5, url, title, body, branch, state: "merged" });
await linker.branchCreated("acme/app", "feature/mdw-12-login", branchUrl);
await linker.commits([{ repository: "acme/app", sha, url: commitUrl, message }]);
```

Only items the token can see are linked.

### Webhooks

Verify each delivery against the raw request body before parsing it:

```ts
import { createWebhookVerifier, WebhookVerificationError } from "@meadowboard/sdk";

const verifier = createWebhookVerifier(process.env.MEADOWBOARD_WEBHOOK_SECRET!); // "whsec_..."

export async function handle(req: Request): Promise<Response> {
  const body = await req.text();
  try {
    const id = await verifier.verify(req.headers, body); // deduplicate by id
    const event = JSON.parse(body);
    // ...
    return new Response(null, { status: 204 });
  } catch (e) {
    if (e instanceof WebhookVerificationError) return new Response(null, { status: 401 });
    throw e;
  }
}
```

During a secret rotation, pass both secrets: `createWebhookVerifier([current, previous])`.

## API reference

Every export has TSDoc comments, so editors show them on hover. To browse the full reference as HTML, run `pnpm run api-docs` and open `docs/api/index.html`. CI builds it with warnings treated as errors, so broken `{@link}` references fail the build.

## How the client is generated

The API contract lives in [`specs/`](https://github.com/meadowboard/server/tree/main/specs) in `meadowboard/server` and is released on `specs-vX.Y.Z` tags. `SPECS_VERSION` pins the specs release (or commit) this SDK is built from.

`src/gen/schema.ts` is generated with [openapi-typescript](https://openapi-ts.dev). Never edit it by hand.

```sh
pnpm generate          # fetch the pinned specs and regenerate src/gen
pnpm check-generated   # fail if src/gen is out of date (runs in CI)
pnpm test
```

An hourly `regenerate` workflow checks `meadowboard/server` for a newer `specs-v*` release. When it finds one, it opens a pull request from `specs/update` that bumps `SPECS_VERSION` and regenerates the types, and reports CI on it. It can also be run by hand from the Actions tab, optionally with a specific version. To do it locally, change `SPECS_VERSION`, run `pnpm generate` and commit the result.

## License

Apache License 2.0.

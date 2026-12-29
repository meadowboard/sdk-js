# Guide

How to use the main parts of the TypeScript SDK. Every export has TSDoc comments, so your editor shows them on hover, and complete programs are in [`examples/`](../examples).

## Events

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

## Mutations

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

## Syncing with an external tracker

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

To let someone link an item with an issue that already exists, for example from an app's tool, call `requestLink` with a client that acts for them. The link starts at once, or when a person approves it if their changes need a review. The issue isn't written when the link starts: what differs is proposed as a change of the item.

## Linking pull requests, branches and commits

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

Only items the token can see are linked. `linkPullRequest` links a pull request with an item it doesn't name. If the store also implements `pullRequestLinks`, later events of that pull request update the link.

## Tools for agents

An app can offer agents MCP tools (`mcp_tools` in its manifest). `@meadowboard/sdk/apptools` answers their calls: it verifies the signature, runs the tool and answers with its result. Set `act_for_caller` on a tool that reads or changes the workspace. `call.client()` then sees exactly what the caller sees, and an agent whose changes need a review gets a proposal:

```ts
import { checkMutation, createWebhookVerifier, mutate } from "@meadowboard/sdk";
import { createToolHandler } from "@meadowboard/sdk/apptools";

const handleTools = createToolHandler({
  verifier: createWebhookVerifier(signingSecret),
  client: { baseUrl: "https://example.meadowboard.com/v1" },
  tools: {
    rename_item: async (call) => {
      const { item_id, title } = call.arguments as { item_id: string; title: string };
      // Use call.client(), never the app's own client.
      const result = checkMutation(await mutate(call.client(), "updateItemFields", { item_id, fields: { title } }));
      return { text: `The new title is ${result.status}.`, structured: { status: result.status } };
    },
  },
});
// handleTools(request: Request): Promise<Response>
```

## Webhooks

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


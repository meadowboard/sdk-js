# Examples

Small programs that run against a Meadowboard server. They read their settings from environment variables:

| Variable | Used by | Meaning |
|---|---|---|
| `MEADOWBOARD_URL` | all | API base URL including `/v1`, e.g. `https://example.meadowboard.com/v1` |
| `MEADOWBOARD_TOKEN` | list-items, follow-events, auto-label | A bearer token |
| `MEADOWBOARD_CLIENT_ID`, `MEADOWBOARD_CLIENT_SECRET` | agent-auth | OAuth client credentials of an agent |

| Example | Shows |
|---|---|
| [`list-items.ts`](list-items.ts) | Listing every item in a project, following `next_cursor` |
| [`follow-events.ts`](follow-events.ts) | Following the event feed and resuming from a saved cursor |
| [`agent-auth.ts`](agent-auth.ts) | Authenticating an agent with the client credentials grant |
| [`auto-label.ts`](auto-label.ts) | A small agent: labels new items that match a keyword, using typed event payloads and `mutate` |

They import `@meadowboard/sdk`, which resolves to this package, so build it first. Node.js 24 runs TypeScript directly:

```sh
pnpm build
MEADOWBOARD_URL=https://example.meadowboard.com/v1 MEADOWBOARD_TOKEN=... \
  node examples/list-items.ts 0193c9e2-0000-7000-8000-000000000002
```

Each example has a test in `test/examples.test.ts` that runs it against a fake server.

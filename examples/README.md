# Examples

Small programs that run against a Meadowboard server. They read their settings from environment variables:

| Variable | Used by | Meaning |
|---|---|---|
| `MEADOWBOARD_URL` | all | API base URL including `/v1`, e.g. `https://example.meadowboard.com/v1` |
| `MEADOWBOARD_TOKEN` | list-items, follow-events, auto-label, find-duplicates, stuck-work, carry-over, release-notes, timesheet, import-csv | A bearer token |
| `MEADOWBOARD_CLIENT_ID`, `MEADOWBOARD_CLIENT_SECRET` | agent-auth | OAuth client credentials of an agent |
| `MEADOWBOARD_CLIENT_ID` | app-login | Client ID of a public app registered with the redirect URI `http://127.0.0.1/callback` |
| `WELCOME_BASE_URL`, plus `MEADOWBOARD_CLIENT_ID`, `MEADOWBOARD_CLIENT_SECRET` and `MEADOWBOARD_SIGNING_SECRET` once installed | welcome-app | The `https` address the app is reached at, and the credentials its installation returned |

| Example | Shows |
|---|---|
| [`list-items.ts`](list-items.ts) | Listing every item in a project, following `next_cursor` |
| [`follow-events.ts`](follow-events.ts) | Following the event feed and resuming from a saved cursor |
| [`agent-auth.ts`](agent-auth.ts) | Authenticating an agent with the client credentials grant |
| [`app-login.ts`](app-login.ts) | Signing a person in from a command-line app with the authorization code grant, PKCE and a loopback redirect |
| [`auto-label.ts`](auto-label.ts) | A small agent: labels new items that match a keyword, using typed event payloads and `mutate` |
| [`welcome-app.ts`](welcome-app.ts) | A complete installable app: manifest, message catalogue, a webhook that verifies signatures, OAuth client credentials, and a comment on every new item |
| [`stuck-work.ts`](stuck-work.ts) | Combining an insight with a query: lists the items in progress or in review for longer than 85% of recently finished work took, using the cycle time summary and a `status_changed_at` filter |
| [`carry-over.ts`](carry-over.ts) | Ending a sprint: lists the open items of a project's last ended cycle and, with `--apply`, moves them to the next cycle with `updateItemFields`, each based on the item's version so concurrent edits come back as conflicts |
| [`release-notes.ts`](release-notes.ts) | Release notes: prints a Markdown line for each finished item of a named release, in the order they were finished, and with `--apply` saves the notes as the release's description with `updateRelease` |
| [`timesheet.ts`](timesheet.ts) | Timesheet export: writes the time logged between two days as CSV, one row per worklog with its day, whose time it is, the item and the minutes, optionally for one project |
| [`import-csv.ts`](import-csv.ts) | Import from a CSV file, such as an export from another tracker: maps title, description, status, priority and labels to new items of a project, prints what it would create and what it couldn't map, and creates them only with `--apply` |
| [`find-duplicates.ts`](find-duplicates.ts) | A triage agent that keeps a person in the loop: finds semantically similar items and proposes "duplicates" links for review with `propose` |

They import `@meadowboard/sdk`, which resolves to this package, so build it first. Node.js 24 runs TypeScript directly:

```sh
pnpm build
MEADOWBOARD_URL=https://example.meadowboard.com/v1 MEADOWBOARD_TOKEN=... \
  node examples/list-items.ts 0193c9e2-0000-7000-8000-000000000002
```

Each example has a test in `test/examples.test.ts` that runs it against a fake server.

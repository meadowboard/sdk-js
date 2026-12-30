import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createClient } from "../src/index.js";
import { run as agentAuth } from "../examples/agent-auth.js";
import { run as appLogin } from "../examples/app-login.js";
import { run as autoLabel } from "../examples/auto-label.js";
import { endedAndNext, run as carryOver } from "../examples/carry-over.js";
import { run as findDuplicates } from "../examples/find-duplicates.js";
import { run as followEvents } from "../examples/follow-events.js";
import { run as listItems } from "../examples/list-items.js";
import { run as releaseNotes } from "../examples/release-notes.js";
import { parseCSV, run as importCSV } from "../examples/import-csv.js";
import { run as stuckWork } from "../examples/stuck-work.js";
import { run as timesheet } from "../examples/timesheet.js";
import { welcomeApp } from "../examples/welcome-app.js";
import { createWebhookVerifier } from "../src/index.js";

const BASE = "https://example.test/v1";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const item = (number: number, title: string) => ({
  id: `0193c9e2-0000-7000-8000-00000000001${number}`,
  project_id: "0193c9e2-0000-7000-8000-000000000002",
  number,
  title,
  status_id: "0193c9e2-0000-7000-8000-000000000003",
  version: 1,
});

const event = (seq: number, type: string, kind: "human" | "agent" | "app") => ({
  seq,
  id: "0193c9e2-0000-7000-8000-000000000001",
  type,
  schema_version: 1,
  occurred_at: "2026-12-02T17:50:00Z",
  actor: { id: "0193c9e2-0000-7000-8000-000000000002", kind },
  subject: { kind: "item" },
  payload: {},
});

describe("examples", () => {
  it("list-items follows next_cursor", async () => {
    const mb = createClient({
      baseUrl: BASE,
      fetch: async (req) => {
        const cursor = new URL(req.url).searchParams.get("cursor");
        return cursor === "p2"
          ? json({ items: [item(2, "Second")], next_cursor: null })
          : json({ items: [item(1, "First")], next_cursor: "p2" });
      },
    });
    const lines: string[] = [];
    await listItems(mb, "0193c9e2-0000-7000-8000-000000000002", (l) => lines.push(l));
    expect(lines).toEqual(["#1\tFirst", "#2\tSecond"]);
  });

  it("stuck-work lists what has taken longer than 85% of finished work, oldest first", async () => {
    const bodies: Record<string, any> = {};
    const mb = createClient({
      baseUrl: BASE,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        bodies[path] = await req.json();
        if (path === "/v1/insights/series")
          return json({
            chart: "cycle_time",
            interval: "week",
            measure: "count",
            time_zone: "UTC",
            items: 9,
            points: [],
            summary: { completed: 9, p50_hours: 30, p85_hours: 120 },
          });
        return json({
          items: [{ ...item(7, "Migrate the billing exports"), status_changed_at: "2026-12-08T12:00:00Z" }],
          next_cursor: null,
        });
      },
    });
    const lines: string[] = [];
    await stuckWork(mb, "0193c9e2-0000-7000-8000-000000000002", (l) => lines.push(l), Date.parse("2026-12-20T12:00:00Z"));
    expect(lines).toEqual([
      "85% of the work finished in the last 12 weeks took 5d or less. Taking longer:",
      "#7\t12d\tMigrate the billing exports",
    ]);
    expect(bodies["/v1/insights/series"]).toMatchObject({ chart: "cycle_time", interval: "week", from: "2026-09-28", to: "2026-12-20" });
    expect(bodies["/v1/items/query"]).toMatchObject({
      filter: { all: [{ field: "project" }, { field: "status_category" }, { field: "status_changed_at", op: "before", value: "2026-12-15T12:00:00.000Z" }] },
      order_by: { field: "status_changed_at", direction: "asc" },
    });
  });

  it("carry-over lists an ended cycle's open items and moves them with their base versions", async () => {
    const cycle = (n: number, starts_on: string, ends_on: string) => ({
      id: `0193c9e2-0000-7000-8000-0000000000c${n}`,
      project_id: "0193c9e2-0000-7000-8000-000000000002",
      name: `Sprint ${n}`,
      starts_on,
      ends_on,
      version: 1,
    });
    const cycles = [cycle(3, "2026-12-28", "2027-01-10"), cycle(1, "2026-11-30", "2026-12-13"), cycle(2, "2026-12-14", "2026-12-27")];
    const queries: any[] = [];
    const mutations: any[] = [];
    const mb = createClient({
      baseUrl: BASE,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/v1/projects/0193c9e2-0000-7000-8000-000000000002")
          return json({ id: "0193c9e2-0000-7000-8000-000000000002", key: "APP", name: "Mobile app", cycles, labels: [], statuses: [] });
        if (path === "/v1/items/query") {
          queries.push(await req.json());
          return json({ items: [{ ...item(7, "Offline search"), version: 4 }, { ...item(9, "Dark mode icons"), version: 2 }], next_cursor: null });
        }
        mutations.push(await req.json());
        return json({ status: mutations.length === 2 ? "conflict" : "applied" });
      },
    });
    const now = Date.parse("2026-12-29T09:00:00Z");
    const lines: string[] = [];
    await carryOver(mb, "0193c9e2-0000-7000-8000-000000000002", false, (l) => lines.push(l), now);
    expect(lines).toEqual([
      "Sprint 2 left 2 open; run with --apply to move them to Sprint 3:",
      "#7\tOffline search",
      "#9\tDark mode icons",
    ]);
    expect(mutations).toEqual([]);
    expect(queries[0]).toMatchObject({
      filter: {
        all: [
          { field: "cycle", op: "in", value: [cycles[2]!.id] },
          { field: "status_category", op: "not_in", value: ["done", "cancelled"] },
        ],
      },
      order_by: { field: "priority", direction: "asc" },
    });

    lines.length = 0;
    await carryOver(mb, "0193c9e2-0000-7000-8000-000000000002", true, (l) => lines.push(l), now);
    expect(lines).toEqual([
      "Moving 2 open items from Sprint 2 to Sprint 3:",
      "#7\tapplied\tOffline search",
      "#9\tconflict\tDark mode icons",
    ]);
    expect(mutations[0]).toMatchObject({
      name: "updateItemFields",
      args: { item_id: item(7, "").id, fields: { cycle_id: cycles[0]!.id } },
      base: { item_version: 4 },
    });

    expect(endedAndNext(cycles, "2026-12-01")).toEqual({ ended: undefined, next: undefined });
    expect(endedAndNext(cycles, "2027-02-01")).toEqual({ ended: cycles[0], next: undefined });
  });

  it("import-csv reads quoted CSV", () => {
    expect(parseCSV('a,"b, ""c"""\r\n"line\nbreak",\n')).toEqual([
      ["a", 'b, "c"'],
      ["line\nbreak", ""],
    ]);
  });

  it("import-csv maps rows to items and creates them only with --apply", async () => {
    const status = (n: number, category: string, name: string | null) => ({
      id: `0193c9e2-0000-7000-8000-0000000000a${n}`,
      project_id: "0193c9e2-0000-7000-8000-000000000002",
      category,
      name,
      name_key: name ? null : `status.${category}`,
      position: n,
      version: 1,
    });
    const mutations: any[] = [];
    const mb = createClient({
      baseUrl: BASE,
      fetch: async (req) => {
        if (new URL(req.url).pathname === "/v1/mutations") {
          mutations.push(await req.json());
          return json({ status: "applied", seq: 1 });
        }
        return json({
          project: { id: "0193c9e2-0000-7000-8000-000000000002", key: "APP", name: "Mobile app" },
          statuses: [status(1, "backlog", null), status(2, "in_progress", "Doing"), status(3, "done", null)],
          labels: [{ id: "0193c9e2-0000-7000-8000-0000000000b1", name: "Bug", color: "red", version: 1 }],
          cycles: [],
          releases: [],
          latest_update: null,
        });
      },
    });
    const file =
      "Title,Description,Status,Priority,Labels,Reporter\n" +
      'Crash on start,"Opens, then closes.",In Progress,High,bug;Crash,Ann\n' +
      "Offline search,,doing,2,,Bo\n" +
      ",no title,,,,\n" +
      "Old idea,,Won't do,P9,,Cy\n";

    const lines: string[] = [];
    await importCSV(mb, "0193c9e2-0000-7000-8000-000000000002", file, false, (l) => lines.push(l));
    expect(lines).toEqual([
      'row 2: would create "Crash on start" (no label "Crash")',
      'row 3: would create "Offline search"',
      "row 4: skipped, no title",
      'row 5: would create "Old idea" (no status "Won\'t do", no priority "P9")',
    ]);
    expect(mutations).toEqual([]);

    lines.length = 0;
    await importCSV(mb, "0193c9e2-0000-7000-8000-000000000002", file, true, (l) => lines.push(l));
    expect(lines.at(-1)).toBe("3 items submitted to APP.");
    expect(mutations.map((m) => m.name)).toEqual(["createItem", "createItem", "createItem"]);
    expect(mutations[0].args).toMatchObject({
      title: "Crash on start",
      body_md: "Opens, then closes.",
      status_id: "0193c9e2-0000-7000-8000-0000000000a2",
      priority: 2,
      label_ids: ["0193c9e2-0000-7000-8000-0000000000b1"],
    });
    expect(mutations[0].args.item_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(mutations[1].args.status_id).toBe("0193c9e2-0000-7000-8000-0000000000a2");
    expect(mutations[2].args).not.toHaveProperty("status_id");
    expect(mutations[2].args).not.toHaveProperty("priority");
  });

  it("timesheet writes every worklog of a period as CSV", async () => {
    const entry = (n: number, ref: string, title: string, minutes: number, spentOn: string, note: string, spentBy?: string) => ({
      project_id: "0193c9e2-0000-7000-8000-000000000002",
      item_ref: ref,
      item_title: title,
      worklog: {
        id: `0193c9e2-0000-7000-8000-0000000000b${n}`,
        item_id: `0193c9e2-0000-7000-8000-00000000001${n}`,
        actor_id: `0193c9e2-0000-7000-8000-0000000000c${n}`,
        on_behalf_of_actor_id: null,
        ...(spentBy ? { spent_by_actor_id: spentBy } : {}),
        minutes,
        spent_on: spentOn,
        note,
        created_at: `${spentOn}T16:00:00Z`,
      },
    });
    const urls: URL[] = [];
    const mb = createClient({
      baseUrl: BASE,
      fetch: async (req) => {
        const url = new URL(req.url);
        urls.push(url);
        return url.searchParams.get("cursor") === "c2"
          ? json({ entries: [entry(2, "APP-9", 'Dark mode, "icons"', 30, "2026-12-01", "")], next_cursor: null })
          : json({
              entries: [entry(1, "APP-7", "Offline search", 90, "2026-12-03", "Index, part 1", "0193c9e2-0000-7000-8000-0000000000d1")],
              next_cursor: "c2",
            });
      },
    });
    const lines: string[] = [];
    await timesheet(mb, "2026-12-01", "2026-12-07", "0193c9e2-0000-7000-8000-000000000002", (l) => lines.push(l));
    expect(urls.map((u) => u.pathname)).toEqual(["/v1/timesheet/entries", "/v1/timesheet/entries"]);
    expect(urls[0]!.searchParams.get("from")).toBe("2026-12-01");
    expect(urls[0]!.searchParams.get("to")).toBe("2026-12-07");
    expect(urls[0]!.searchParams.get("project_id")).toBe("0193c9e2-0000-7000-8000-000000000002");
    expect(lines).toEqual([
      "day,spent_by,item,title,minutes,note",
      '2026-12-03,0193c9e2-0000-7000-8000-0000000000d1,APP-7,Offline search,90,"Index, part 1"',
      '2026-12-01,0193c9e2-0000-7000-8000-0000000000c2,APP-9,"Dark mode, ""icons""",30,',
    ]);
  });

  it("release-notes prints a release's finished items and saves them as its description", async () => {
    const release = (n: number, name: string) => ({
      id: `0193c9e2-0000-7000-8000-0000000000a${n}`,
      project_id: "0193c9e2-0000-7000-8000-000000000002",
      name,
      description_md: "",
      starts_on: null,
      target_on: null,
      released_at: null,
      version: 1,
    });
    const releases = [release(1, "1.0"), release(2, "Spring launch")];
    let items = [item(7, "Offline search"), item(9, "Dark mode icons")];
    const queries: any[] = [];
    const mutations: any[] = [];
    const mb = createClient({
      baseUrl: BASE,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/v1/projects/0193c9e2-0000-7000-8000-000000000002")
          return json({ project: { id: "0193c9e2-0000-7000-8000-000000000002", key: "APP", name: "Mobile app" }, releases, cycles: [], labels: [], statuses: [] });
        if (path === "/v1/items/query") {
          queries.push(await req.json());
          return json({ items, next_cursor: null });
        }
        mutations.push(await req.json());
        return json({ status: "applied" });
      },
    });
    const lines: string[] = [];
    // Names match ignoring case, as the server compares them.
    await releaseNotes(mb, "0193c9e2-0000-7000-8000-000000000002", "spring LAUNCH", false, (l) => lines.push(l));
    expect(lines).toEqual(["- Offline search (APP-7)", "- Dark mode icons (APP-9)"]);
    expect(mutations).toEqual([]);
    expect(queries[0]).toMatchObject({
      filter: {
        all: [
          { field: "release", op: "in", value: [releases[1]!.id] },
          { field: "status_category", op: "in", value: ["done"] },
        ],
      },
      order_by: { field: "status_changed_at", direction: "asc" },
    });

    lines.length = 0;
    await releaseNotes(mb, "0193c9e2-0000-7000-8000-000000000002", "Spring launch", true, (l) => lines.push(l));
    expect(lines.at(-1)).toBe("Saved as the description of Spring launch: applied");
    expect(mutations).toEqual([
      expect.objectContaining({
        name: "updateRelease",
        args: { release_id: releases[1]!.id, fields: { description_md: "- Offline search (APP-7)\n- Dark mode icons (APP-9)" } },
      }),
    ]);

    lines.length = 0;
    await releaseNotes(mb, "0193c9e2-0000-7000-8000-000000000002", "2.0", true, (l) => lines.push(l));
    expect(lines).toEqual(["The project has no release named 2.0."]);
    items = [];
    lines.length = 0;
    await releaseNotes(mb, "0193c9e2-0000-7000-8000-000000000002", "1.0", true, (l) => lines.push(l));
    expect(lines).toEqual(["Nothing in 1.0 is finished yet."]);
    expect(mutations).toHaveLength(1);
  });

  it("follow-events resumes from and saves the cursor", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mb-"));
    const cursorFile = join(dir, "cursor");
    await writeFile(cursorFile, "4\n");
    const afters: string[] = [];
    const controller = new AbortController();
    const mb = createClient({
      baseUrl: BASE,
      fetch: async (req) => {
        const after = new URL(req.url).searchParams.get("after")!;
        afters.push(after);
        if (afters.length === 2) controller.abort(); // stop once the feed polls again
        return json({ events: after === "4" ? [event(5, "item.created", "agent"), event(6, "item.updated", "human")] : [] });
      },
    });
    const lines: string[] = [];
    const { signal } = controller;
    await expect(followEvents(mb, cursorFile, (l) => lines.push(l), { signal, pollIntervalMs: 5 })).rejects.toThrow();

    expect(lines).toEqual(["5\titem.created\tagent", "6\titem.updated\thuman"]);
    expect(afters.slice(0, 2)).toEqual(["4", "6"]);
    expect((await readFile(cursorFile, "utf8")).trim()).toBe("6");
  });

  it("agent-auth gets a token and calls /me", async () => {
    const fetch = async (req: Request) => {
      if (req.url.endsWith("/oauth/token")) {
        return req.headers.get("Authorization") === `Basic ${btoa("agent-1:s3cret")}`
          ? json({ access_token: "at-1", expires_in: 3600 })
          : json({ error: "invalid_client" }, 401);
      }
      return req.headers.get("Authorization") === "Bearer at-1"
        ? json({ kind: "agent", display_name: "triage-bot" })
        : json({ title: "Unauthorized" }, 401);
    };
    expect(await agentAuth({ baseUrl: BASE, clientId: "agent-1", clientSecret: "s3cret", fetch })).toEqual({
      kind: "agent",
      display_name: "triage-bot",
    });
    await expect(agentAuth({ baseUrl: BASE, clientId: "agent-1", clientSecret: "wrong", fetch })).rejects.toThrow(
      "invalid_client",
    );
  });

  it("auto-label labels only matching new items", async () => {
    const labelId = "0193c9e2-0000-7000-8000-0000000000b1";
    const created = (seq: number, number: number, title: string) => ({
      ...event(seq, "item.created", "human"),
      payload: { item: item(number, title) },
    });
    const mutations: Record<string, unknown>[] = [];
    const controller = new AbortController();
    const mb = createClient({
      baseUrl: BASE,
      fetch: async (req) => {
        if (req.url.includes("/mutations")) {
          mutations.push((await req.json()) as Record<string, unknown>);
          return json({ status: "proposed", proposal_id: "0193c9e2-0000-7000-8000-0000000000c1" });
        }
        const after = new URL(req.url).searchParams.get("after");
        return after === "0"
          ? json({
              next_after: 3,
              events: [
                created(1, 7, "App crashes on login"),
                created(2, 8, "Update the docs"),
                { ...event(3, "item.teleported", "human"), payload: {} },
              ],
            })
          : (controller.abort(), json({ next_after: 3, events: [] })); // caught up: stop
      },
    });
    const lines: string[] = [];
    const { signal } = controller;
    await expect(autoLabel(mb, labelId, "CRASH", (l) => lines.push(l), { signal, pollIntervalMs: 5 })).rejects.toThrow();

    expect(lines).toEqual(["#7 App crashes on login: proposed"]);
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toMatchObject({ name: "addLabel", args: { item_id: item(7, "").id, label_id: labelId } });
  });

  it("find-duplicates proposes links for close matches", async () => {
    const created = (seq: number, number: number, title: string) => ({
      ...event(seq, "item.created", "human"),
      payload: { item: item(number, title) },
    });
    const old = item(1, "Safari login crash");
    const searches: Record<string, unknown>[] = [];
    const mutations: Record<string, unknown>[] = [];
    const controller = new AbortController();
    const mb = createClient({
      baseUrl: BASE,
      fetch: async (req) => {
        if (req.url.endsWith("/search/similar")) {
          const q = (await req.json()) as Record<string, unknown>;
          searches.push(q);
          if (q.item_id === item(7, "").id) return json({ model: "m1", results: [{ score: 0.95, item: old }] });
          if (q.item_id === item(8, "").id) return json({ model: "m1", results: [] });
          return new Response(JSON.stringify({ title: "Unavailable", reason_key: "search.embeddings_unavailable" }), {
            status: 409,
            headers: { "Content-Type": "application/problem+json" },
          });
        }
        if (req.url.endsWith("/mutations")) {
          mutations.push((await req.json()) as Record<string, unknown>);
          return json({ status: "applied", seq: 10 });
        }
        const after = new URL(req.url).searchParams.get("after");
        return after === "0"
          ? json({
              next_after: 3,
              events: [created(1, 7, "Login crashes on Safari"), created(2, 8, "Update the docs"), created(3, 9, "Export to CSV")],
            })
          : (controller.abort(), json({ next_after: 3, events: [] })); // caught up: stop
      },
    });
    const lines: string[] = [];
    const { signal } = controller;
    await expect(findDuplicates(mb, 0.9, (l) => lines.push(l), { signal, pollIntervalMs: 5 })).rejects.toThrow();

    expect(lines).toEqual(["#7: proposed as a duplicate of #1 (0.95)", "#9: similarity search unavailable, skipped"]);
    expect(searches).toHaveLength(3);
    expect(searches[0]).toEqual({ item_id: item(7, "").id, limit: 1, min_score: 0.9 });
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toMatchObject({
      name: "createProposal",
      args: { mutation: { name: "linkItems", args: { from_item_id: item(7, "").id, to_item_id: old.id, kind: "duplicates" } } },
    });
  });

  describe("app-login", () => {
    // A fake authorization server and API that checks PKCE. The test's
    // "browser" calls authorize() instead of a person signing in.
    function fakeServer() {
      const challenges = new Map<string, string>();
      const authorize = (url: string) => {
        const q = new URL(url).searchParams;
        expect(q.get("code_challenge_method")).toBe("S256");
        challenges.set("code-1", q.get("code_challenge")!);
        return `${q.get("redirect_uri")}?code=code-1&state=${encodeURIComponent(q.get("state")!)}`;
      };
      const fetch = async (req: Request) => {
        if (req.url.endsWith("/oauth/token")) {
          const form = new URLSearchParams(await req.text());
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.get("code_verifier")!));
          const s256 = btoa(String.fromCharCode(...new Uint8Array(digest)))
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/=+$/, "");
          return s256 === challenges.get(form.get("code")!) && form.get("client_id") === "cli-app"
            ? json({ access_token: "at-1", token_type: "Bearer", expires_in: 3600 })
            : json({ error: "invalid_grant" }, 400);
        }
        return req.headers.get("Authorization") === "Bearer at-1"
          ? json({ kind: "human", display_name: "Ada" })
          : json({ title: "Unauthorized" }, 401);
      };
      return { authorize, fetch };
    }

    it("signs in with PKCE", async () => {
      const { authorize, fetch } = fakeServer();
      const me = await appLogin({
        baseUrl: BASE,
        clientId: "cli-app",
        fetch,
        open: (url) => void globalThis.fetch(authorize(url)),
      });
      expect(me).toEqual({ kind: "human", display_name: "Ada" });
    });

    it("rejects a redirect with a foreign state", async () => {
      const { fetch } = fakeServer();
      const login = appLogin({
        baseUrl: BASE,
        clientId: "cli-app",
        fetch,
        open: (url) => {
          const redirect = new URL(url).searchParams.get("redirect_uri")!;
          void globalThis.fetch(`${redirect}?code=code-1&state=forged`);
        },
      });
      await expect(login).rejects.toThrow("state mismatch");
    });
  });

  it("welcome-app serves its manifest, verifies deliveries and comments once on a new item", async () => {
    const itemId = "0193c9e2-0000-7000-8000-000000000011";
    const goneId = "0193c9e2-0000-7000-8000-000000000012";
    const key = new TextEncoder().encode("a test signing secret, 32 bytes!");
    const secret = `whsec_${Buffer.from(key).toString("base64")}`;
    const mutations: any[] = [];
    const mb = createClient({
      baseUrl: BASE,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (path === `/v1/items/${itemId}`) {
          return json({ item: { ...item(1, "App crashes on login"), id: itemId }, attachments: [], links: [] });
        }
        if (path === "/v1/mutations") {
          mutations.push(await req.json());
          return json({ status: "applied", seq: 2 });
        }
        return new Response(JSON.stringify({ status: 404, reason_key: "item.not_found" }), {
          status: 404,
          headers: { "Content-Type": "application/problem+json" },
        });
      },
    });
    const lines: string[] = [];
    const app = welcomeApp("https://welcome.example.com", { mb, verifier: createWebhookVerifier(secret) }, (l) =>
      lines.push(l),
    );

    const manifest = await (await app(new Request("https://welcome.example.com/manifest.json"))).json();
    expect(manifest).toMatchObject({ id: "com.example.welcome", base_url: "https://welcome.example.com" });
    const catalogue = await (await app(new Request("https://welcome.example.com/locales/en.json"))).json();
    expect(catalogue["comment.welcome"]).toBeTruthy();

    const hmacKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const deliver = async (id: string, subject: string, signed = true) => {
      const body = JSON.stringify({
        ...event(1, "item.created", "human"),
        id,
        subject: { kind: "item", id: subject },
        payload: { item: { ...item(1, "Whatever the webhook says"), id: subject } },
      });
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = await crypto.subtle.sign("HMAC", hmacKey, new TextEncoder().encode(`${id}.${ts}.${body}`));
      const headers: Record<string, string> = signed
        ? { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${Buffer.from(sig).toString("base64")}` }
        : {};
      const res = await app(new Request("https://welcome.example.com/hooks/meadowboard", { method: "POST", headers, body }));
      return res.status;
    };

    expect(await deliver("0193c9e2-0000-7000-8000-000000000001", itemId, false)).toBe(401);
    expect(await deliver("0193c9e2-0000-7000-8000-000000000002", itemId)).toBe(204);
    expect(await deliver("0193c9e2-0000-7000-8000-000000000002", itemId)).toBe(204); // a retry
    expect(await deliver("0193c9e2-0000-7000-8000-000000000003", goneId)).toBe(204);
    expect(mutations).toHaveLength(1);
    expect(mutations[0]).toMatchObject({ name: "addComment", args: { item_id: itemId } });
    expect(mutations[0].args.body_md).toBe(catalogue["comment.welcome"]);
    // The title comes from the API, not from the webhook payload.
    expect(lines).toEqual(["#1 App crashes on login: applied"]);
  });
});

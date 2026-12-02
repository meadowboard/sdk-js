import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createClient } from "../src/index.js";
import { run as agentAuth } from "../examples/agent-auth.js";
import { run as appLogin } from "../examples/app-login.js";
import { run as autoLabel } from "../examples/auto-label.js";
import { run as findDuplicates } from "../examples/find-duplicates.js";
import { run as followEvents } from "../examples/follow-events.js";
import { run as listItems } from "../examples/list-items.js";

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
});

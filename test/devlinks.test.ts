import { describe, expect, it } from "vitest";
import { createClient } from "../src/index.js";
import { closingRefs, Linker, refs, type Link, type Store } from "../src/devlinks/index.js";

const itemId = "0193c9e2-0000-7000-8000-000000000001";
const projectId = "0193c9e2-0000-7000-8000-0000000000b1";
const todo = "0193c9e2-0000-7000-8000-0000000000c1";
const done = "0193c9e2-0000-7000-8000-0000000000c2";
const prUrl = "https://code.example.org/octo/hello/pull/5";

describe("refs", () => {
  it.each([
    ["MDW-12", ["MDW-12"]],
    ["feature/mdw-12-login-crash", ["MDW-12"]],
    ["Fix MDW-12 and API2-7 (see MDW-12)", ["MDW-12", "API2-7"]],
    ["MDW-1 MDW-2", ["MDW-1", "MDW-2"]],
    ["utf-8, sha-256, x-1", ["UTF-8", "SHA-256"]],
    ["MDW-0 MDW-012 9AB-1 A-1", []],
    ["XMDW-12x and MDW-12x", []],
    ["", []],
  ])("finds the references in %j", (text, want) => {
    expect(refs(text)).toEqual(want);
  });
});

describe("closingRefs", () => {
  it.each([
    ["Fixes MDW-12", ["MDW-12"]],
    ["This closes mdw-3, MDW-4 and MDW-5.", ["MDW-3", "MDW-4", "MDW-5"]],
    ["Resolved: MDW-9", ["MDW-9"]],
    ["Related to MDW-12", []],
    ["Prefix MDW-12, fixed later", []],
    ["fixes\nMDW-1", ["MDW-1"]],
  ])("finds what %j closes", (text, want) => {
    expect(closingRefs(text)).toEqual(want);
  });
});

class MemStore implements Store {
  links: Link[] = [];
  async putDevLink(l: Link): Promise<void> {
    const i = this.links.findIndex(
      (o) => o.itemId === l.itemId && o.kind === l.kind && o.repository === l.repository && o.ref === l.ref,
    );
    if (i >= 0) this.links[i] = l;
    else this.links.push(l);
  }
  async devLinks(id: string): Promise<Link[]> {
    return this.links.filter((l) => l.itemId === id);
  }
}

const json = (body: unknown, status = 200, type = "application/json") =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": type } });

function setup(status: string) {
  const lookups = new Map<string, number>();
  const mutations: any[] = [];
  const fetch = async (req: Request): Promise<Response> => {
    const path = new URL(req.url).pathname.replace(/^\/v1/, "");
    if (path.startsWith("/item-refs/")) {
      const ref = decodeURIComponent(path.slice("/item-refs/".length));
      lookups.set(ref, (lookups.get(ref) ?? 0) + 1);
      if (ref !== "MDW-12") return json({ status: 404, reason_key: "item.not_found" }, 404, "application/problem+json");
      return json({
        item: { id: itemId, project_id: projectId, status_id: status, number: 12, title: "Crash", version: 7 },
        attachments: [],
        links: [],
      });
    }
    if (path === `/projects/${projectId}`) {
      // Out of order, to check the Linker sorts by position.
      return json({
        project: { id: projectId },
        statuses: [
          { id: done, category: "done", position: 1 },
          { id: todo, category: "todo", position: 0 },
        ],
      });
    }
    if (path === "/mutations" && req.method === "POST") {
      mutations.push(await req.json());
      return json({ status: "proposed", proposal_id: "p" });
    }
    return new Response("not found", { status: 404 });
  };
  const client = createClient({ baseUrl: "https://mb.example/v1", fetch });
  const store = new MemStore();
  const linker = new Linker({ client, store, messages: { mergedRationale: (pr) => `merged ${pr.url}` } });
  return { linker, store, lookups, mutations };
}

describe("Linker", () => {
  it("links a pull request to the items it names and caches misses", async () => {
    const { linker, store, lookups, mutations } = setup(todo);
    const pr = {
      repository: "octo/hello",
      number: 5,
      url: prUrl,
      title: "Fix the crash",
      branch: "mdw-12-crash",
      body: "See UTF-8.",
      state: "open" as const,
    };
    await linker.pullRequest(pr);
    await linker.pullRequest(pr);
    expect(store.links).toHaveLength(1);
    expect(store.links[0]).toMatchObject({ itemId, kind: "pull_request", ref: "5", state: "open" });
    expect(lookups.get("UTF-8")).toBe(1);
    expect(mutations).toEqual([]);
  });

  it.each([
    ["closes", "Fixes MDW-12", todo, true],
    ["only mentions", "Related to MDW-12", todo, false],
    ["already done", "Fixes MDW-12", done, false],
  ])("a merged pull request that %s the item", async (_name, body, status, proposes) => {
    const { linker, mutations } = setup(status);
    await linker.pullRequest({ repository: "octo/hello", number: 5, url: prUrl, title: "Fix the crash", body, state: "merged" });
    if (!proposes) {
      expect(mutations).toEqual([]);
      return;
    }
    expect(mutations).toHaveLength(1);
    const m = mutations[0];
    expect(m.name).toBe("createProposal");
    expect(m.args.mutation).toMatchObject({ name: "setStatus", args: { item_id: itemId, status_id: done }, base: { item_version: 7 } });
    expect(m.args.rationale_md).toBe(`merged ${prUrl}`);
    expect(m.evidence).toEqual({ pull_requests: [{ url: prUrl, title: "Fix the crash", state: "merged" }] });
  });

  it("links commits and branches", async () => {
    const { linker, store } = setup(todo);
    await linker.commits([
      { repository: "octo/hello", sha: "abc1234", url: "https://code.example.org/c/abc1234", message: "MDW-12: fix the crash\n\nLonger text" },
      { repository: "octo/hello", sha: "def5678", url: "https://code.example.org/c/def5678", message: "Unrelated" },
    ]);
    await linker.branchCreated("octo/hello", "feature/mdw-12", "https://code.example.org/octo/hello/src/branch/feature/mdw-12");
    expect(store.links.map((l) => [l.kind, l.title])).toEqual([
      ["commit", "MDW-12: fix the crash"],
      ["branch", "feature/mdw-12"],
    ]);
  });

  it("runs the next call after one fails", async () => {
    const store = new MemStore();
    const failing = new Linker({
      client: createClient({ baseUrl: "https://mb.example/v1", fetch: async () => json({ status: 400 }, 400, "application/problem+json") }),
      store,
      messages: { mergedRationale: () => "" },
    });
    await expect(failing.branchCreated("octo/hello", "mdw-12", "u")).rejects.toThrow();
    // A second call that also reaches the server shows the queue didn't stall.
    await expect(failing.branchCreated("octo/hello", "mdw-12", "u")).rejects.toThrow();
    expect(store.links).toEqual([]);
  });
});

describe("Linker.linkPullRequest", () => {
  it("links an item the pull request doesn't name, and keeps it up to date", async () => {
    const { linker, store, mutations } = setup(todo);
    const all = store as Store;
    all.pullRequestLinks = async (repository, number) =>
      store.links.filter((l) => l.kind === "pull_request" && l.repository === repository && l.ref === number);
    const pr = { repository: "octo/hello", number: 5, url: prUrl, title: "Fix the crash" };
    await linker.linkPullRequest(itemId, { ...pr, state: "open" });
    expect(store.links).toMatchObject([{ itemId, kind: "pull_request", ref: "5", state: "open" }]);
    await linker.pullRequest({ ...pr, state: "merged" });
    expect(store.links).toMatchObject([{ itemId, state: "merged" }]);
    expect(mutations).toEqual([]);
  });
});

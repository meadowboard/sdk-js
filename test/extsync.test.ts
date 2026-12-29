import { beforeEach, describe, expect, it } from "vitest";
import { createClient } from "../src/index.js";
import {
  IssueNotFoundError,
  MemoryStore,
  Syncer,
  TemporaryError,
  type Comment,
  type Issue,
  type Link,
  type LinkRequest,
  type Messages,
  type Route,
  type State,
  type Tracker,
} from "../src/extsync/index.js";
import type { Event } from "../src/events/feed.js";
import type { Schemas } from "../src/mutations/types.js";

const self = "0193c9e2-0000-7000-8000-0000000000a0";
const human = "0193c9e2-0000-7000-8000-0000000000a1";
const projectId = "0193c9e2-0000-7000-8000-0000000000b1";
const backlog = "0193c9e2-0000-7000-8000-0000000000c1";
const todo = "0193c9e2-0000-7000-8000-0000000000c2";
const doing = "0193c9e2-0000-7000-8000-0000000000c3";
const done = "0193c9e2-0000-7000-8000-0000000000c4";
const cancelled = "0193c9e2-0000-7000-8000-0000000000c5";
const itemId = "0193c9e2-0000-7000-8000-0000000000d1";
const t0 = Date.UTC(2026, 11, 7, 10);
const at = (minutes: number) => new Date(t0 + minutes * 60_000);

type Item = Schemas["Item"];
type Mutation = { name: string; args: Record<string, any> };

const json = (body: unknown, status = 200, type = "application/json") =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": type } });

/** The part of the Meadowboard API the Syncer uses. */
class FakeServer {
  items = new Map<string, Item>();
  mutations: Mutation[] = [];
  events: (after: number) => unknown = () => ({ next_after: 0, events: [] });

  fetch = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/v1/, "");
    if (path === "/me") return json({ actor: { id: self, display_name: "Tracker", kind: "app" }, role: "member", scopes: [] });
    if (path === "/actors") {
      return json({ actors: [{ id: human, display_name: "Ada", kind: "human", status: "active" }], next_cursor: null });
    }
    if (path === `/projects/${projectId}`) {
      const cats = [
        [backlog, "backlog"],
        [todo, "todo"],
        [doing, "in_progress"],
        [done, "done"],
        [cancelled, "cancelled"],
      ] as const;
      // Positions out of order, to check the Syncer sorts them.
      const statuses = cats.map(([id, category], i) => ({ id, category, position: 10 - i, project_id: projectId })).reverse();
      return json({ project: { id: projectId }, statuses });
    }
    if (path.startsWith("/items/")) {
      const it = this.items.get(path.slice("/items/".length));
      if (!it) return json({ status: 404, reason_key: "item.not_found", title: "Not found" }, 404, "application/problem+json");
      return json({ item: it, attachments: [], links: [] });
    }
    if (path === "/sync/events") return json(this.events(Number(url.searchParams.get("after"))));
    if (path === "/mutations" && req.method === "POST") {
      const m = (await req.json()) as Mutation;
      this.mutations.push(m);
      if (m.name === "createProposal") return json({ status: "proposed", proposal_id: m.args.proposal_id });
      return json({ status: "applied", seq: 1 });
    }
    return new Response("not found", { status: 404 });
  };

  setItem(it: Partial<Item> & { id: string }) {
    this.items.set(it.id, {
      project_id: projectId,
      title: "",
      body_md: "",
      status_id: todo,
      version: 1,
      updated_at: new Date(t0).toISOString(),
      ...it,
    } as Item);
  }

  /** Returns and forgets the mutations submitted so far. */
  take(): Mutation[] {
    const m = this.mutations;
    this.mutations = [];
    return m;
  }
}

/** A tracker in memory. */
class FakeTracker implements Tracker {
  issues = new Map<string, Issue>();
  comments: string[] = [];
  updates = 0;
  /** Thrown once by the next call. */
  fail: unknown;
  now = at(0);
  #next = 0;

  #takeFail() {
    const e = this.fail;
    this.fail = undefined;
    if (e) throw e;
  }

  async issue(key: string) {
    this.#takeFail();
    const is = this.issues.get(key);
    if (!is) throw new IssueNotFoundError(key);
    return { ...is };
  }

  async createIssue(container: string, s: State) {
    const key = `${container}#${++this.#next}`;
    const is: Issue = { key, container, url: `https://tracker.example/${key}`, ...s, updatedAt: this.now };
    this.issues.set(key, is);
    return { ...is };
  }

  async updateIssue(key: string, s: State) {
    const is = this.issues.get(key)!;
    Object.assign(is, s, { updatedAt: this.now });
    this.updates++;
    return { ...is };
  }

  async addComment(key: string, body: string) {
    this.comments.push(`${key}: ${body}`);
    return `c${this.comments.length}`;
  }
}

const messages: Messages = {
  commentToTracker: (author, body) => `${author} wrote: ${body}`,
  commentFromTracker: (c) => `${c.author} wrote on the tracker: ${c.body}`,
  rationale: (is) => `Changed in ${is.url}`,
};

const quiet = { warn() {}, error() {} };

let srv: FakeServer;
let tracker: FakeTracker;
let store: MemoryStore;
let syncer: Syncer;

function setup(route: Partial<Route> = {}) {
  srv = new FakeServer();
  tracker = new FakeTracker();
  store = new MemoryStore();
  let n = 0;
  syncer = new Syncer({
    client: createClient({ baseUrl: "https://mb.test/v1", fetch: srv.fetch }),
    tracker,
    store,
    messages,
    routes: [{ ...route, projectId, container: "org/repo" }],
    app: "com.example.tracker",
    issueField: "issue",
    issueUrlField: "issue_url",
    newId: () => `0193c9e2-0000-7000-8000-${String(900 + ++n).padStart(12, "0")}`,
    minBackoffMs: 1,
    logger: quiet,
  });
}

/** Sets up an item and an issue that are in sync. */
async function linked() {
  srv.setItem({ id: itemId, title: "Crash", body_md: "Steps", status_id: todo, version: 3 });
  tracker.issues.set("org/repo#1", {
    key: "org/repo#1",
    container: "org/repo",
    url: "https://tracker.example/org/repo#1",
    title: "Crash",
    body: "Steps",
    closed: false,
    notPlanned: false,
    updatedAt: at(0),
  });
  await syncer.linkItem(itemId, "org/repo#1");
  srv.take();
  tracker.updates = 0;
}

const issue1 = () => tracker.issues.get("org/repo#1")!;

function event(type: string, actor: string, subject: Event["subject"], when: Date, payload: Record<string, unknown> = {}) {
  return syncer.handleEvent({
    seq: 1,
    id: "0193c9e2-0000-7000-8000-0000000000f1",
    type,
    schema_version: 1,
    workspace_id: "0193c9e2-0000-7000-8000-0000000000f2",
    occurred_at: when.toISOString(),
    actor: { id: actor, kind: "human" },
    subject,
    payload,
  } as Event);
}

const itemSubject = (id: string): Event["subject"] => ({ kind: "item", id, project_id: projectId });
const proposalSubject = (id: string): Event["subject"] => ({ kind: "proposal", id });

function proposed(m: Mutation | undefined) {
  expect(m?.name).toBe("createProposal");
  const inner = m!.args.mutation;
  return { name: inner.name as string, args: inner.args as Record<string, any>, id: m!.args.proposal_id as string, base: inner.base };
}

const state = (s: Partial<State>): State => ({ title: "", body: "", closed: false, notPlanned: false, ...s });
const stateOf = (is: Issue): State => ({ title: is.title, body: is.body, closed: is.closed, notPlanned: is.notPlanned });

describe("Syncer", () => {
  beforeEach(() => setup());

  it("linkItem makes the issue match the item and sets the fields", async () => {
    srv.setItem({ id: itemId, title: "Crash", body_md: "Steps", status_id: done });
    tracker.issues.set("org/repo#1", { key: "org/repo#1", container: "", url: "https://tracker.example/org/repo#1", ...state({ title: "old" }), updatedAt: at(0) });

    await syncer.linkItem(itemId, "org/repo#1");

    expect(stateOf(issue1())).toEqual(state({ title: "Crash", body: "Steps", closed: true }));
    const fields = srv.take().map((m) => {
      expect(m.name).toBe("setCustomFieldValue");
      expect(m.args.app).toBe("com.example.tracker");
      return `${m.args.key}=${m.args.value}`;
    });
    expect(fields.sort()).toEqual(["issue=org/repo#1", "issue_url=https://tracker.example/org/repo#1"]);
  });

  it("pushes an item change to the issue once", async () => {
    await linked();
    srv.setItem({ id: itemId, title: "Crash on login", body_md: "Steps", status_id: cancelled, version: 4 });

    await event("item.updated", human, itemSubject(itemId), at(1));

    expect(stateOf(issue1())).toEqual(state({ title: "Crash on login", body: "Steps", closed: true, notPlanned: true }));
    expect(srv.take()).toEqual([]);
    tracker.updates = 0;
    await event("item.updated", human, itemSubject(itemId), at(1));
    expect(tracker.updates).toBe(0);
  });

  it("lets a newer change on the tracker win, and proposes it", async () => {
    await linked();
    srv.setItem({ id: itemId, title: "Mine", body_md: "Steps", status_id: todo, version: 4 });
    Object.assign(issue1(), { title: "Theirs", updatedAt: at(2) });

    await event("item.updated", human, itemSubject(itemId), at(1));
    expect(issue1().title).toBe("Theirs");

    await syncer.issueChanged("org/repo#1");
    const m = srv.take();
    expect(m).toHaveLength(1);
    const p = proposed(m[0]);
    expect(p.name).toBe("updateItemFields");
    expect(p.args.fields.title).toBe("Theirs");
  });

  it("keeps a newer item change over an older one on the tracker", async () => {
    await linked();
    srv.setItem({ id: itemId, title: "Mine", body_md: "Steps", status_id: todo, version: 4, updated_at: at(3).toISOString() });
    Object.assign(issue1(), { title: "Theirs", updatedAt: at(1) });

    await event("item.updated", human, itemSubject(itemId), at(3));
    expect(issue1().title).toBe("Mine");
    await syncer.issueChanged("org/repo#1");
    expect(srv.take()).toEqual([]);
  });

  it.each([
    ["title", (is: Issue) => (is.title = "Crash on login"), "updateItemFields", (a: any) => expect(a.fields.title).toBe("Crash on login")],
    ["closed", (is: Issue) => (is.closed = true), "setStatus", (a: any) => expect(a.status_id).toBe(done)],
    [
      "not planned",
      (is: Issue) => Object.assign(is, { closed: true, notPlanned: true }),
      "setStatus",
      (a: any) => expect(a.status_id).toBe(cancelled),
    ],
  ])("proposes an issue's %s change once", async (_, change, want, check) => {
    await linked();
    change(issue1());
    issue1().updatedAt = at(1);

    await syncer.issueChanged("org/repo#1");
    const m = srv.take();
    expect(m).toHaveLength(1);
    const p = proposed(m[0]);
    expect(p.name).toBe(want);
    check(p.args);
    expect(p.base).toEqual({ item_version: 3 });

    await syncer.issueChanged("org/repo#1");
    expect(srv.take()).toEqual([]);
  });

  it("doesn't echo an approved change back to the issue", async () => {
    await linked();
    issue1().title = "Crash on login";
    await syncer.issueChanged("org/repo#1");
    const { id } = proposed(srv.take()[0]);

    srv.setItem({ id: itemId, title: "Crash on login", body_md: "Steps", status_id: todo, version: 4 });
    await event("proposal.approved", human, proposalSubject(id), at(1));
    await event("item.updated", self, itemSubject(itemId), at(1));

    expect(tracker.updates).toBe(0);
    const l = await store.linkByItem(itemId);
    expect(l?.synced.title).toBe("Crash on login");
    expect(l?.proposed).toBeUndefined();
    expect(l?.proposals).toEqual([]);
  });

  it("writes Meadowboard's version back when a proposal is rejected", async () => {
    await linked();
    Object.assign(issue1(), { title: "Spam", body: "Edited" });
    await syncer.issueChanged("org/repo#1");
    const { id } = proposed(srv.take()[0]);

    await event("proposal.rejected", human, proposalSubject(id), at(1));

    expect(stateOf(issue1())).toEqual(state({ title: "Crash", body: "Steps" }));
  });

  it("proposes a new issue as an item and links it when approved", async () => {
    setup({ importIssues: true });
    tracker.issues.set("org/repo#5", {
      key: "org/repo#5",
      container: "org/repo",
      url: "https://tracker.example/org/repo#5",
      ...state({ title: "Docs", body: "Typo" }),
      updatedAt: at(0),
    });

    await syncer.issueChanged("org/repo#5");
    const m = srv.take();
    expect(m).toHaveLength(1);
    const p = proposed(m[0]);
    expect(p.name).toBe("createItem");
    expect(p.args).toMatchObject({ title: "Docs", body_md: "Typo", project_id: projectId });
    const newItem = p.args.item_id as string;

    await syncer.issueChanged("org/repo#5");
    expect(srv.take()).toEqual([]);

    srv.setItem({ id: newItem, title: "Docs", body_md: "Typo", status_id: backlog });
    await event("proposal.approved", human, proposalSubject(p.id), at(0));
    await event("item.created", self, itemSubject(newItem), at(0));

    const l = await store.linkByIssue("org/repo#5");
    expect(l).toMatchObject({ state: "linked", itemId: newItem });
    expect(srv.take().filter((m) => m.name === "setCustomFieldValue")).toHaveLength(2);
  });

  it("doesn't propose a rejected new issue again", async () => {
    setup({ importIssues: true });
    tracker.issues.set("org/repo#5", { key: "org/repo#5", container: "org/repo", url: "", ...state({ title: "Spam" }), updatedAt: at(0) });
    await syncer.issueChanged("org/repo#5");
    const { id } = proposed(srv.take()[0]);
    await event("proposal.rejected", human, proposalSubject(id), at(0));

    tracker.issues.get("org/repo#5")!.title = "Spam again";
    await syncer.issueChanged("org/repo#5");
    expect(srv.take()).toEqual([]);
  });

  it.each([
    ["without import", {}, false],
    ["when closed", { importIssues: true }, true],
  ])("ignores a new issue %s", async (_, route, closed) => {
    setup(route);
    tracker.issues.set("org/repo#5", { key: "org/repo#5", container: "org/repo", url: "", ...state({ title: "Docs", closed }), updatedAt: at(0) });
    await syncer.issueChanged("org/repo#5");
    expect(srv.take()).toEqual([]);
  });

  it.each([false, true])("creates an issue for a new item only when the route says so (%s)", async (create) => {
    setup({ createIssues: create });
    srv.setItem({ id: itemId, title: "New", status_id: backlog });
    await event("item.created", human, itemSubject(itemId), at(0));

    expect(tracker.issues.size).toBe(create ? 1 : 0);
    if (!create) return;
    expect(issue1().title).toBe("New");
    expect((await store.linkByItem(itemId))?.state).toBe("linked");
  });

  it("copies comments both ways without echo", async () => {
    await linked();
    const commentId = "0193c9e2-0000-7000-8000-0000000000e1";
    const payload = {
      comment: { id: commentId, item_id: itemId, author_actor_id: human, body_md: "Looking", created_at: at(0).toISOString() },
    };
    const commentSubject = (id: string): Event["subject"] => ({ kind: "comment", id });

    await event("comment.created", human, commentSubject(commentId), at(0), payload);
    await event("comment.created", human, commentSubject(commentId), at(0), payload);
    expect(tracker.comments).toEqual(["org/repo#1: Ada wrote: Looking"]);

    // The tracker reports the app's own comment back.
    await syncer.commentAdded({ key: "c1", issueKey: "org/repo#1", author: "app", body: "Ada wrote: Looking" });
    expect(srv.take()).toEqual([]);

    const c: Comment = { key: "c9", issueKey: "org/repo#1", author: "@grace", body: "Same here" };
    await syncer.commentAdded(c);
    await syncer.commentAdded(c);
    const m = srv.take();
    expect(m.map((x) => x.name)).toEqual(["addComment"]);
    expect(m[0]!.args).toMatchObject({ item_id: itemId, body_md: "@grace wrote on the tracker: Same here" });

    // The copy comes back from the feed as the app's own comment.
    const copy = m[0]!.args;
    await event("comment.created", self, commentSubject(copy.comment_id), at(0), {
      comment: { id: copy.comment_id, item_id: itemId, author_actor_id: self, body_md: copy.body_md, created_at: at(0).toISOString() },
    });
    expect(tracker.comments).toHaveLength(1);

    await syncer.commentAdded({ key: "c10", issueKey: "org/repo#1", author: "app", body: "x", mine: true });
    expect(srv.take()).toEqual([]);
  });

  it("unlinks a deleted item", async () => {
    await linked();
    await event("item.deleted", human, itemSubject(itemId), at(0));
    expect((await store.linkByItem(itemId))?.state).toBe("unlinked");

    issue1().title = "Changed";
    await syncer.issueChanged("org/repo#1");
    expect(srv.take()).toEqual([]);
  });

  it("retries temporary failures only", async () => {
    await linked();
    issue1().title = "Crash on login";
    tracker.fail = new TemporaryError(new Error("rate limited"), 1);
    await syncer.issueChanged("org/repo#1");
    expect(srv.take()).toHaveLength(1);

    issue1().title = "Other";
    const boom = new Error("bad credentials");
    tracker.fail = boom;
    await expect(syncer.issueChanged("org/repo#1")).rejects.toBe(boom);
  });

  it("follows the event feed from the stored cursor", async () => {
    await linked();
    srv.setItem({ id: itemId, title: "From the feed", body_md: "Steps", status_id: todo, version: 4 });
    await store.setCursor(41);
    const afters: number[] = [];
    srv.events = (after) => {
      afters.push(after);
      if (after !== 41) return { next_after: 42, events: [] };
      return {
        next_after: 42,
        events: [
          {
            seq: 42,
            id: "0193c9e2-0000-7000-8000-0000000000f3",
            type: "item.updated",
            schema_version: 1,
            workspace_id: "0193c9e2-0000-7000-8000-0000000000f2",
            occurred_at: at(1).toISOString(),
            actor: { id: human, kind: "human" },
            subject: itemSubject(itemId),
            payload: {},
          },
        ],
      };
    };
    syncer = new Syncer({
      client: createClient({ baseUrl: "https://mb.test/v1", fetch: srv.fetch }),
      tracker,
      store,
      messages,
      routes: [{ projectId, container: "org/repo" }],
      app: "com.example.tracker",
      pollIntervalMs: 1,
      logger: quiet,
    });

    const ctrl = new AbortController();
    const running = syncer.run(ctrl.signal);
    await expect.poll(() => store.cursor()).toBe(42);
    ctrl.abort();
    await expect(running).rejects.toThrow();

    expect(issue1().title).toBe("From the feed");
    expect(afters[0]).toBe(41);
  });
});

describe("requestLink", () => {
  const proposalId = "0193c9e2-0000-7000-8000-0000000000e1";
  const other = "0193c9e2-0000-7000-8000-0000000000d2";
  const applied = { status: "applied", seq: 1 };
  const waits = { status: "proposed", proposal_id: proposalId };
  let callerSees: boolean;
  let asked: Mutation[];
  let request: LinkRequest;

  function start(answer: unknown) {
    setup({ importIssues: true });
    srv.setItem({ id: itemId, title: "Crash", body_md: "Steps", version: 3 });
    tracker.issues.set("org/repo#1", {
      key: "org/repo#1",
      container: "org/repo",
      url: "https://tracker.example/org/repo#1",
      ...state({ title: "It crashes", body: "Steps" }),
      updatedAt: at(0),
    });
    callerSees = true;
    asked = [];
    const fetch = async (req: Request) => {
      if (req.method === "POST") {
        asked.push((await req.json()) as Mutation);
        return json(answer);
      }
      if (!callerSees) return json({ status: 404, reason_key: "item.not_found" }, 404, "application/problem+json");
      return json({ item: { id: itemId, project_id: projectId }, attachments: [], links: [] });
    };
    const client = createClient({ baseUrl: "https://mb.test/v1", fetch });
    request = { client, itemId, container: "org/repo", issueKey: "org/repo#1" };
  }

  const setField = (value?: string) =>
    srv.setItem({
      id: itemId,
      title: "Crash",
      body_md: "Steps",
      version: 4,
      custom_fields: value ? { "com.example.tracker": { issue: value } } : {},
    });

  async function expectStarted() {
    expect(await store.linkByItem(itemId)).toMatchObject({ state: "linked", issueKey: "org/repo#1" });
    expect(tracker.updates).toBe(0);
    const [first, ...rest] = srv.take();
    expect(proposed(first)).toMatchObject({ name: "updateItemFields", args: { fields: { title: "It crashes" } } });
    expect(rest.map((m) => m.name)).toEqual(["setCustomFieldValue", "setCustomFieldValue"]);
  }

  it("starts an applied link without writing to the issue", async () => {
    start(applied);
    expect(await syncer.requestLink(request)).toMatchObject({ state: "linked", issue: { key: "org/repo#1" } });
    expect(asked).toMatchObject([
      { name: "setCustomFieldValue", args: { item_id: itemId, app: "com.example.tracker", key: "issue", value: "org/repo#1" } },
    ]);
    await expectStarted();
    expect((await syncer.requestLink(request)).state).toBe("linked");
    expect(asked).toHaveLength(1);
  });

  it("starts a proposed link only when it is approved", async () => {
    start(waits);
    for (let i = 0; i < 2; i++) expect(await syncer.requestLink(request)).toMatchObject({ state: "pending", proposalId });
    expect(asked).toHaveLength(1);

    await event("item.updated", human, itemSubject(itemId), at(0));
    await syncer.issueChanged("org/repo#1");
    expect((await store.linkByItem(itemId))?.state).toBe("pending");
    expect(srv.take()).toEqual([]);

    setField("org/repo#1");
    // A tracker that is down doesn't lose the approval.
    tracker.fail = new TemporaryError("down");
    await expect(event("proposal.approved", human, proposalSubject(proposalId), at(0))).rejects.toThrow(TemporaryError);
    await event("proposal.approved", human, proposalSubject(proposalId), at(0));
    await expectStarted();
  });

  it.each([
    ["rejected", "proposal.rejected", undefined],
    ["superseded", "proposal.superseded", undefined],
    ["approved but changed again", "proposal.approved", "org/repo#2"],
    ["approved but cleared", "proposal.approved", undefined],
  ])("never starts a link that was %s", async (_, type, value) => {
    start(waits);
    await syncer.requestLink(request);
    setField(value);
    await event(type, human, proposalSubject(proposalId), at(0));
    await event("item.updated", human, itemSubject(itemId), at(0));
    expect(await store.linkByItem(itemId)).toMatchObject({ state: "unlinked", proposals: [] });
    expect(srv.take()).toEqual([]);
    expect(tracker.updates).toBe(0);
    await syncer.requestLink(request);
    expect(asked).toHaveLength(2);
  });

  const link = (l: Partial<Link>) =>
    store.putLink({ itemId, projectId, issueKey: "org/repo#1", issueUrl: "", state: "linked", synced: state({}), proposals: [], ...l });

  it.each<[string, () => unknown, object]>([
    ["an item the caller can't see", () => (callerSees = false), { code: "item_not_found" }],
    ["an item the app can't see", () => srv.items.delete(itemId), { code: "item_not_found" }],
    ["a container without a route", () => (request.container = "org/secret"), { code: "not_routed" }],
    ["an issue that moved", () => (issue1().container = "org/secret"), { name: "IssueNotFoundError" }],
    ["an unknown issue", () => (request.issueKey = "org/repo#9"), { name: "IssueNotFoundError" }],
    ["an issue of another item", () => link({ itemId: other }), { code: "issue_linked" }],
    ["an issue proposed as a new item", () => link({ itemId: other, state: "pending", proposed: state({}) }), { code: "issue_linked" }],
    ["an item with another issue", () => link({ issueKey: "org/repo#2" }), { code: "item_linked" }],
  ])("refuses %s", async (_, change, want) => {
    start(applied);
    await change();
    await expect(syncer.requestLink(request)).rejects.toMatchObject(want);
    expect([...asked, ...srv.take()]).toEqual([]);
  });

  it("passes on why the caller's change was rejected", async () => {
    start({ status: "rejected", reason_key: "agent.paused" });
    await expect(syncer.requestLink(request)).rejects.toMatchObject({ name: "MutationError", reasonKey: "agent.paused" });
    expect(await store.linkByItem(itemId)).toBeUndefined();
  });
});

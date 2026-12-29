import type { Client } from "../client.js";
import { MeadowboardProblem, retryDelay, unwrap } from "../errors.js";
import { EventFeed, type Event } from "../events/feed.js";
import type { components } from "../gen/schema.js";
import { checkMutation } from "../mutations/check.js";
import { mutate } from "../mutations/mutate.js";
import { propose } from "../mutations/propose.js";
import type { MutationResult } from "../mutations/submit.js";
import { uuidv7 } from "../mutations/uuidv7.js";
import { paginate } from "../paginate.js";
import { fields, type Field, type Link, type Store } from "./store.js";
import {
  IssueNotFoundError,
  TemporaryError,
  type Comment,
  type Issue,
  type Messages,
  type State,
  type Tracker,
} from "./tracker.js";

type Item = components["schemas"]["Item"];
type Status = components["schemas"]["Status"];
type StatusCategory = Status["category"];

/** Connects a Meadowboard project with a container in the tracker. */
export interface Route {
  projectId: string;
  container: string;
  /**
   * Copy every new item of the project to a new issue. Leave it off for a
   * public container unless everything in the project may be published.
   */
  createIssues?: boolean;
  /** Propose a new item for every new open issue. */
  importIssues?: boolean;
}

/** Asks to link an item with an issue that already exists. */
export interface LinkRequest {
  /**
   * Acts for whoever asks, for example the client of an app tool call. It
   * decides whether they can see the item and whether the link applies or
   * needs a review. It needs items:read and items:write.
   */
  client: Client;
  itemId: string;
  /** With `issueKey`, names the issue. */
  container: string;
  issueKey: string;
}

/** Where a requested link stands. */
export interface LinkResult {
  /** `linked`, or `pending` until a person approves the proposal. */
  state: "linked" | "pending";
  /** The proposal of a pending link. */
  proposalId?: string;
  issue: Issue;
}

/**
 * Why {@link Syncer.requestLink} refused a link:
 *
 * - `item_not_found`: the caller or the app can't see the item.
 * - `not_routed`: no route connects the item's project with the container.
 * - `item_linked`: the item is already linked with another issue.
 * - `issue_linked`: the issue is already linked with another item, or waits
 *   for review as a new one.
 */
export type LinkRefusal = "item_not_found" | "not_routed" | "item_linked" | "issue_linked";

/** Thrown when {@link Syncer.requestLink} refuses a link. */
export class LinkRefusedError extends Error {
  constructor(readonly code: LinkRefusal) {
    super(`extsync: link refused: ${code}`);
    this.name = "LinkRefusedError";
  }
}

/** Receives failures the Syncer retries or skips. */
export interface Logger {
  warn(message: string, data: Record<string, unknown>): void;
  error(message: string, data: Record<string, unknown>): void;
}

export interface SyncerOptions {
  client: Client;
  tracker: Tracker;
  store: Store;
  messages: Messages;
  routes: readonly Route[];
  /** The app's manifest id, the namespace of its custom fields. */
  app: string;
  /**
   * Custom field keys from the app's manifest. When set, a linked item shows
   * the issue's key (a string field) and its URL (a url field) in them.
   */
  issueField?: string;
  issueUrlField?: string;
  /** Defaults to the console. */
  logger?: Logger;
  /** How often the event feed is polled when caught up, in ms. */
  pollIntervalMs?: number;
  /** First wait between retries of temporary failures, in ms. Defaults to 1000. */
  minBackoffMs?: number;
  /** Cap for the wait between retries, in ms. Defaults to 5 minutes. */
  maxBackoffMs?: number;
  /** Makes ids for new items, comments and proposals. Defaults to {@link uuidv7}. */
  newId?: () => string;
}

/**
 * Keeps Meadowboard items in sync with issues in an external tracker, such
 * as GitHub or Forgejo issues, in both directions.
 *
 * - Changes made in Meadowboard are pushed to the linked issue: title,
 *   description, open or closed, and new comments.
 * - Changes made in the tracker come back as proposals (`createProposal`),
 *   so a person reviews them before they apply. A new open issue in a
 *   tracked container becomes a proposed new item. Comments are copied
 *   directly.
 * - Each side's last agreed state is remembered per link, so the Syncer
 *   sends only real changes, never echoes its own writes back, and detects
 *   when both sides changed the same field. Then the newer change wins.
 * - A rejected proposal keeps Meadowboard's version: the Syncer writes it
 *   back to the issue.
 * - Temporary failures are retried with backoff; the event feed resumes from
 *   the stored cursor after a restart.
 *
 * Statuses map through their category, never through a status id or name:
 * done and cancelled items are closed issues, everything else is open.
 *
 * Start it with {@link Syncer.run}, and call {@link Syncer.issueChanged} and
 * {@link Syncer.commentAdded} when the tracker reports a change, for example
 * from a verified webhook. Calls may overlap; the Syncer handles one change
 * at a time.
 *
 * The app's token needs items:read, items:write (which also allows
 * proposing), comments:read, comments:write, projects:read and, to name
 * comment authors, members:read.
 */
export class Syncer {
  readonly #o: SyncerOptions;
  #queue: Promise<unknown> = Promise.resolve();
  #self: string | undefined;
  readonly #statuses = new Map<string, Status[]>();
  readonly #names = new Map<string, string>();

  constructor(options: SyncerOptions) {
    this.#o = options;
  }

  /**
   * Follows the event feed from the stored cursor and pushes Meadowboard's
   * changes to the tracker until `signal` aborts. Temporary failures are
   * retried with backoff; other failures are logged and the event skipped,
   * so one broken issue can't stop the sync.
   */
  async run(signal?: AbortSignal): Promise<void> {
    const after = await this.#o.store.cursor();
    const feed = new EventFeed(this.#o.client, {
      after,
      ...(this.#o.pollIntervalMs !== undefined ? { pollIntervalMs: this.#o.pollIntervalMs } : {}),
      ...(signal ? { signal } : {}),
    });
    for await (const ev of feed) {
      try {
        await this.#retry(() => this.handleEvent(ev), signal);
      } catch (e) {
        if (signal?.aborted) throw e;
        this.#logger.error("extsync: skipped an event that failed", { event: ev.type, seq: ev.seq, error: e });
      }
      await this.#o.store.setCursor(feed.cursor);
    }
  }

  /**
   * Brings an issue's change into Meadowboard: reads the issue's current
   * state and proposes what changed, or proposes a new item for a new issue
   * of a route that imports issues. Retries temporary failures until
   * `signal` aborts, so don't await it while a webhook sender waits.
   */
  issueChanged(key: string, signal?: AbortSignal): Promise<void> {
    return this.#retry(() => this.#locked(() => this.#issueChanged(key)), signal);
  }

  /** Copies a new tracker comment to the linked item. Retries like {@link issueChanged}. */
  commentAdded(comment: Comment, signal?: AbortSignal): Promise<void> {
    return this.#retry(() => this.#locked(() => this.#commentAdded(comment)), signal);
  }

  /** Links an item with an existing issue and makes the issue match the item. */
  linkItem(itemId: string, issueKey: string): Promise<void> {
    return this.#locked(() => this.#linkItem(itemId, issueKey));
  }

  /**
   * Links an item with an existing issue for someone else. The request is a
   * change of the item's `issueField`, made with the request's client, so it
   * is reviewed like any other change of theirs: when it becomes a proposal,
   * the link starts once {@link run} sees that a person approved it.
   *
   * It only links issues in a container that a route connects with the
   * item's project. Unlike {@link linkItem} it leaves the issue as it is:
   * what differs from the item is proposed as a change of the item. From then
   * on the two are kept in sync, so later changes of the item are written to
   * the issue.
   *
   * Throws a {@link LinkRefusedError}, an {@link IssueNotFoundError} for an
   * issue that doesn't exist or isn't in the container, or a `MutationError`.
   */
  requestLink(request: LinkRequest): Promise<LinkResult> {
    return this.#locked(() => this.#requestLink(request));
  }

  /** Pushes one Meadowboard event to the tracker. {@link run} calls it for every event of the feed. */
  handleEvent(ev: Event): Promise<void> {
    return this.#locked(() => this.#handleEvent(ev));
  }

  #locked<T>(f: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(async () => {
      await this.#init();
      return f();
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #init(): Promise<void> {
    if (this.#self !== undefined) return;
    const me = unwrap(await this.#o.client.GET("/me"));
    this.#self = me.actor.id;
  }

  async #retry(f: () => Promise<void>, signal?: AbortSignal): Promise<void> {
    const maxBackoff = this.#o.maxBackoffMs ?? 5 * 60_000;
    let backoff = this.#o.minBackoffMs ?? 1000;
    for (;;) {
      try {
        return await f();
      } catch (e) {
        if (signal?.aborted) throw signal.reason;
        let wait: number;
        if (e instanceof TemporaryError) {
          wait = Math.min(Math.max(backoff, e.retryAfterMs ?? 0), maxBackoff);
        } else if (isTransientProblem(e)) {
          wait = retryDelay(e, backoff, maxBackoff);
        } else {
          throw e;
        }
        this.#logger.warn("extsync: retrying", { error: e, waitMs: wait });
        await sleep(wait, signal);
        backoff = Math.min(backoff * 2, maxBackoff);
      }
    }
  }

  get #logger(): Logger {
    return this.#o.logger ?? console;
  }

  #newId(): string {
    return this.#o.newId ? this.#o.newId() : uuidv7();
  }

  #routeForProject(id: string): Route | undefined {
    return this.#o.routes.find((r) => r.projectId === id);
  }

  #routeForContainer(c: string): Route | undefined {
    return this.#o.routes.find((r) => r.container === c);
  }

  async #handleEvent(ev: Event): Promise<void> {
    switch (ev.type) {
      case "item.created":
      case "item.updated":
        return this.#itemChanged(ev);
      case "comment.created":
        return this.#commentCreated(ev);
      case "item.deleted":
      case "access.revoked":
        return this.#unlink(ev);
      case "proposal.approved":
      case "proposal.superseded":
      case "proposal.rejected":
        return this.#proposalClosed(ev.subject.id, ev.type);
      case "status.created":
      case "status.updated":
      case "status.deleted":
        if (ev.subject.project_id) this.#statuses.delete(ev.subject.project_id);
    }
  }

  async #itemChanged(ev: Event): Promise<void> {
    if (ev.subject.kind !== "item") return;
    const { store, tracker } = this.#o;
    const link = await store.linkByItem(ev.subject.id);
    if (link && isRequested(link)) return; // starts when its proposal is approved
    if (!link) {
      if (ev.type !== "item.created" || ev.actor.id === this.#self || !ev.subject.project_id) return;
      const route = this.#routeForProject(ev.subject.project_id);
      if (!route?.createIssues) return;
      return this.#createIssue(route, ev.subject.id);
    }

    const item = await this.#item(link.itemId);
    if (!item) return this.#markUnlinked(link);
    const local = await this.#itemState(item);

    if (link.state === "pending") {
      // The proposed item was approved.
      link.state = "linked";
      link.projectId = item.project_id;
      link.synced = local;
      link.proposed = undefined;
      await store.putLink(link);
      await this.#setIssueFields(link);
      // The issue may have changed while the proposal waited.
      return this.#issueChanged(link.issueKey);
    }
    if (link.state !== "linked") return;

    let remote: Issue;
    try {
      remote = await tracker.issue(link.issueKey);
    } catch (e) {
      if (e instanceof IssueNotFoundError) return this.#markUnlinked(link);
      throw e;
    }

    const mine = ev.actor.id === this.#self;
    const occurredAt = Date.parse(ev.occurred_at);
    let push = false;
    const want = toState(remote);
    for (const f of fields) {
      const l = get(local, f);
      const r = get(remote, f);
      const synced = get(link.synced, f);
      if (l === r) {
        set(link.synced, f, local);
      } else if (l === synced) {
        // Only the tracker changed it; that comes in as a proposal.
      } else if (mine) {
        // The app's own change (an approved proposal) that the tracker has
        // changed again since: the tracker's change follows as a new proposal.
      } else if (r !== synced && remote.updatedAt.getTime() > occurredAt) {
        // Both changed it and the tracker's change is newer.
      } else {
        set(want, f, local);
        push = true;
      }
    }
    if (link.proposed && sameState(link.proposed, link.synced)) link.proposed = undefined;
    if (push) {
      const updated = await tracker.updateIssue(link.issueKey, want);
      for (const f of fields) {
        if (get(updated, f) === get(local, f)) set(link.synced, f, local);
      }
    }
    await store.putLink(link);
  }

  async #createIssue(route: Route, itemId: string): Promise<void> {
    const item = await this.#item(itemId);
    if (!item) return;
    const local = await this.#itemState(item);
    const issue = await this.#o.tracker.createIssue(route.container, local);
    const link: Link = {
      itemId: item.id,
      projectId: item.project_id,
      issueKey: issue.key,
      issueUrl: issue.url,
      state: "linked",
      synced: toState(issue),
      proposals: [],
    };
    await this.#o.store.putLink(link);
    await this.#setIssueFields(link);
  }

  async #linkItem(itemId: string, key: string): Promise<void> {
    const { store, tracker } = this.#o;
    const other = await store.linkByIssue(key);
    if (other && other.itemId !== itemId && other.state !== "unlinked" && other.state !== "rejected") {
      throw new Error(`extsync: issue ${key} is already linked to item ${other.itemId}`);
    }
    const item = await this.#item(itemId);
    if (!item) throw new Error(`extsync: item ${itemId} not found`);
    const local = await this.#itemState(item);
    let issue = await tracker.issue(key);
    if (!sameState(issue, local)) issue = await tracker.updateIssue(key, local);
    const link: Link = {
      itemId: item.id,
      projectId: item.project_id,
      issueKey: issue.key,
      issueUrl: issue.url,
      state: "linked",
      synced: toState(issue),
      proposals: [],
    };
    await store.putLink(link);
    await this.#setIssueFields(link);
  }

  async #requestLink(req: LinkRequest): Promise<LinkResult> {
    const { store, tracker, app, issueField } = this.#o;
    if (!issueField) throw new TypeError("extsync: requestLink needs an issueField");
    // The caller's view comes first, so nothing about an item they can't see
    // is given away.
    const seen = await readItem(req.client, req.itemId);
    const item = seen && (await this.#item(req.itemId));
    if (!item) throw new LinkRefusedError("item_not_found");
    if (!this.#o.routes.some((r) => r.projectId === item.project_id && r.container === req.container)) {
      throw new LinkRefusedError("not_routed");
    }
    const issue = await tracker.issue(req.issueKey);
    // Trackers follow an issue that moved elsewhere.
    if (issue.container !== req.container) throw new IssueNotFoundError(req.issueKey);

    const other = await store.linkByIssue(issue.key);
    if (other && other.itemId !== item.id && isLive(other)) throw new LinkRefusedError("issue_linked");
    const existing = await store.linkByItem(item.id);
    if (existing && isLive(existing)) {
      if (existing.issueKey !== issue.key) throw new LinkRefusedError("item_linked");
      const proposalId = isRequested(existing) ? existing.proposals[0]?.id : undefined;
      return { state: existing.state, issue, ...(proposalId ? { proposalId } : {}) };
    }

    const result = checkMutation(
      await mutate(req.client, "setCustomFieldValue", { item_id: item.id, app, key: issueField, value: issue.key }),
    );
    const link: Link = {
      itemId: item.id,
      projectId: item.project_id,
      issueKey: issue.key,
      issueUrl: issue.url,
      state: "pending",
      synced: { title: "", body: "", closed: false, notPlanned: false },
      proposals: [],
    };
    if (result.status === "proposed") {
      const proposalId = result.proposal_id;
      if (!proposalId) throw new Error("extsync: request a link: the proposal has no id");
      link.proposals.push({ id: proposalId, fields: [] });
      await store.putLink(link);
      return { state: "pending", proposalId, issue };
    }
    await this.#startLink(link, item, issue);
    return { state: "linked", issue };
  }

  /** Starts a requested link when a person approved it, and drops it otherwise. */
  async #requestClosed(link: Link, approved: boolean): Promise<void> {
    const { tracker, app, issueField } = this.#o;
    const drop = () => {
      link.proposals = [];
      return this.#markUnlinked(link);
    };
    if (!approved) return drop();
    const item = await this.#item(link.itemId);
    // The field may have been changed again since.
    if (!item || !issueField || item.custom_fields?.[app]?.[issueField] !== link.issueKey) return drop();
    let issue: Issue;
    try {
      issue = await tracker.issue(link.issueKey);
    } catch (e) {
      if (e instanceof IssueNotFoundError) return drop();
      throw e;
    }
    link.proposals = [];
    await this.#startLink(link, item, issue);
  }

  /**
   * Starts syncing an item with an existing issue. Meadowboard's version is
   * the agreed one, so the issue's differences are proposed.
   */
  async #startLink(link: Link, item: Item, issue: Issue): Promise<void> {
    const local = await this.#itemState(item);
    link.state = "linked";
    link.projectId = item.project_id;
    link.synced = { ...local };
    await this.#proposeChanges(link, item, local, issue);
    await this.#setIssueFields(link);
  }

  async #issueChanged(key: string): Promise<void> {
    const { store, tracker } = this.#o;
    const link = await store.linkByIssue(key);
    if (link && link.state !== "linked") return; // pending, rejected or unlinked
    let remote: Issue;
    try {
      remote = await tracker.issue(key);
    } catch (e) {
      if (e instanceof IssueNotFoundError) return;
      throw e;
    }
    if (!link) return this.#proposeItem(remote);

    const item = await this.#item(link.itemId);
    if (!item) return this.#markUnlinked(link);
    return this.#proposeChanges(link, item, await this.#itemState(item), remote);
  }

  /** Proposes what changed in the issue since the last agreed state, and stores the link. */
  async #proposeChanges(link: Link, item: Item, local: State, remote: Issue): Promise<void> {
    const { store } = this.#o;
    const changed: Field[] = [];
    for (const f of fields) {
      const l = get(local, f);
      const r = get(remote, f);
      const synced = get(link.synced, f);
      if (l === r) {
        set(link.synced, f, local);
      } else if (r === synced) {
        // Only Meadowboard changed it; the event feed pushes it.
      } else if (l !== synced && Date.parse(item.updated_at) > remote.updatedAt.getTime()) {
        // Both changed it and Meadowboard's change is newer.
      } else if (link.proposed && get(link.proposed, f) === r) {
        // Already proposed.
      } else {
        changed.push(f);
      }
    }
    if (changed.length === 0) return store.putLink(link);

    const rationale = this.#o.messages.rationale(remote);
    const textFields = changed.filter((f) => f !== "closed");
    if (textFields.length > 0) {
      const update: { title?: string; body_md?: string } = {};
      if (textFields.includes("title")) update.title = remote.title;
      if (textFields.includes("body")) update.body_md = remote.body;
      const id = await this.#propose("updateItemFields", { item_id: item.id, fields: update }, rationale, item.version);
      link.proposals.push({ id, fields: textFields });
    }
    if (changed.includes("closed")) {
      const status = await this.#statusFor(item, remote);
      if (status) {
        const id = await this.#propose("setStatus", { item_id: item.id, status_id: status }, rationale, item.version);
        link.proposals.push({ id, fields: ["closed"] });
      }
    }
    link.proposed = toState(remote);
    await store.putLink(link);
  }

  async #proposeItem(issue: Issue): Promise<void> {
    const route = this.#routeForContainer(issue.container);
    if (!route?.importIssues || issue.closed) return;
    const itemId = this.#newId();
    const args: { item_id: string; project_id: string; title: string; body_md?: string } = {
      item_id: itemId,
      project_id: route.projectId,
      title: issue.title,
    };
    if (issue.body) args.body_md = issue.body;
    const id = await this.#propose("createItem", args, this.#o.messages.rationale(issue));
    await this.#o.store.putLink({
      itemId,
      projectId: route.projectId,
      issueKey: issue.key,
      issueUrl: issue.url,
      state: "pending",
      synced: { title: "", body: "", closed: false, notPlanned: false },
      proposed: toState(issue),
      proposals: [{ id, fields: [...fields] }],
    });
  }

  async #propose(
    name: "updateItemFields" | "setStatus" | "createItem",
    args: Record<string, unknown>,
    rationale: string,
    version?: number,
  ): Promise<string> {
    const proposalId = this.#newId();
    // The args are built from the spec's shapes above; the union of the
    // three mutations' args doesn't narrow by name here.
    const result = await propose(this.#o.client, name, args as never, {
      proposalId,
      rationale,
      ...(version !== undefined ? { baseItemVersion: version } : {}),
    });
    check(result, `propose ${name}`);
    return proposalId;
  }

  async #proposalClosed(proposalId: string, event: string): Promise<void> {
    const { store, tracker } = this.#o;
    const link = await store.linkByProposal(proposalId);
    if (!link) return;
    if (isRequested(link)) return this.#requestClosed(link, event === "proposal.approved");
    const i = link.proposals.findIndex((p) => p.id === proposalId);
    const closedFields = link.proposals[i]!.fields;
    link.proposals.splice(i, 1);
    if (event !== "proposal.rejected") return store.putLink(link);
    if (link.state === "pending") {
      link.state = "rejected";
      link.proposed = undefined;
      return store.putLink(link);
    }
    if (link.state !== "linked") return store.putLink(link);

    // Meadowboard keeps its version: write it back to the issue.
    const item = await this.#item(link.itemId);
    if (!item) return this.#markUnlinked(link);
    const local = await this.#itemState(item);
    let remote = await tracker.issue(link.issueKey);
    const want = toState(remote);
    for (const f of closedFields) set(want, f, local);
    if (!sameState(want, remote)) remote = await tracker.updateIssue(link.issueKey, want);
    for (const f of closedFields) {
      if (get(remote, f) === get(local, f)) set(link.synced, f, local);
    }
    if (link.proposals.length === 0) link.proposed = undefined;
    await store.putLink(link);
  }

  async #unlink(ev: Event): Promise<void> {
    const { store } = this.#o;
    let links: Link[] = [];
    if (ev.subject.kind === "item") {
      const l = await store.linkByItem(ev.subject.id);
      if (l) links = [l];
    } else if (ev.subject.kind === "project") {
      links = await store.projectLinks(ev.subject.id);
    }
    for (const l of links) {
      if (l.state === "linked" || l.state === "pending") await this.#markUnlinked(l);
    }
  }

  #markUnlinked(link: Link): Promise<void> {
    link.state = "unlinked";
    return this.#o.store.putLink(link);
  }

  async #commentCreated(ev: Event): Promise<void> {
    if (ev.actor.id === this.#self) return;
    const c = (ev.payload as Partial<components["schemas"]["CommentCreatedPayload"]>).comment;
    if (!c) return;
    const { store, tracker, messages } = this.#o;
    const seenKey = `meadowboard:${c.id}`;
    if (await store.seenComment(seenKey)) return;
    const link = await store.linkByItem(c.item_id);
    if (link?.state !== "linked") return;
    const author = await this.#actorName(c.author_actor_id);
    const key = await tracker.addComment(link.issueKey, messages.commentToTracker(author, c.body_md));
    await store.markComment(`tracker:${key}`);
    await store.markComment(seenKey);
  }

  async #commentAdded(c: Comment): Promise<void> {
    if (c.mine) return;
    const { store, messages } = this.#o;
    const seenKey = `tracker:${c.key}`;
    if (await store.seenComment(seenKey)) return;
    const link = await store.linkByIssue(c.issueKey);
    if (link?.state !== "linked") return;
    const id = this.#newId();
    const result = await mutate(this.#o.client, "addComment", {
      comment_id: id,
      item_id: link.itemId,
      body_md: messages.commentFromTracker(c),
    });
    check(result, `copy comment ${c.key}`);
    await store.markComment(`meadowboard:${id}`);
    await store.markComment(seenKey);
  }

  async #setIssueFields(link: Link): Promise<void> {
    const values: [string | undefined, string][] = [
      [this.#o.issueField, link.issueKey],
      [this.#o.issueUrlField, link.issueUrl],
    ];
    for (const [key, value] of values) {
      if (!key || !value) continue;
      try {
        const result = await mutate(this.#o.client, "setCustomFieldValue", {
          item_id: link.itemId,
          app: this.#o.app,
          key,
          value,
        });
        check(result, "set a custom field");
      } catch (e) {
        // The link works without the field, so don't stop for it.
        this.#logger.warn("extsync: couldn't set a custom field", { item: link.itemId, key, error: e });
      }
    }
  }

  /** Reads an item, or undefined when it is gone or no longer visible. */
  #item(id: string): Promise<Item | undefined> {
    return readItem(this.#o.client, id);
  }

  /** An item as the tracker sees it. */
  async #itemState(item: Item): Promise<State> {
    let statuses = await this.#projectStatuses(item.project_id, false);
    let st = statuses.find((s) => s.id === item.status_id);
    if (!st) {
      // A status created since the statuses were read.
      statuses = await this.#projectStatuses(item.project_id, true);
      st = statuses.find((s) => s.id === item.status_id);
      if (!st) throw new Error(`extsync: item ${item.id} has unknown status ${item.status_id}`);
    }
    return {
      title: item.title,
      body: item.body_md,
      closed: st.category === "done" || st.category === "cancelled",
      notPlanned: st.category === "cancelled",
    };
  }

  /**
   * Picks the item's new status for an issue state: the first status of the
   * matching category. Undefined when the item's status already fits.
   */
  async #statusFor(item: Item, want: State): Promise<string | undefined> {
    const statuses = await this.#projectStatuses(item.project_id, false);
    const cats: StatusCategory[] = want.closed
      ? want.notPlanned
        ? ["cancelled", "done"]
        : ["done"]
      : ["todo", "backlog", "in_progress"];
    if (statuses.some((s) => s.id === item.status_id && cats.includes(s.category))) return undefined;
    for (const cat of cats) {
      const st = statuses.find((s) => s.category === cat); // ordered by position
      if (st) return st.id;
    }
    return undefined;
  }

  async #projectStatuses(projectId: string, refresh: boolean): Promise<Status[]> {
    const cached = this.#statuses.get(projectId);
    if (cached && !refresh) return cached;
    const res = unwrap(
      await this.#o.client.GET("/projects/{projectId}", { params: { path: { projectId } } }),
    );
    const st = [...res.statuses].sort((a, b) => a.position - b.position);
    this.#statuses.set(projectId, st);
    return st;
  }

  /** An actor's display name, or "" when the app can't read it (without members:read). */
  async #actorName(id: string): Promise<string> {
    const known = this.#names.get(id);
    if (known !== undefined) return known;
    try {
      for await (const a of paginate(async (cursor) => {
        const page = unwrap(
          await this.#o.client.GET("/actors", { params: { query: cursor ? { cursor } : {} } }),
        );
        return { items: page.actors, nextCursor: page.next_cursor };
      })) {
        this.#names.set(a.id, a.display_name);
      }
    } catch (e) {
      if (!(e instanceof MeadowboardProblem && e.status === 403)) throw e;
    }
    const name = this.#names.get(id) ?? "";
    this.#names.set(id, name);
    return name;
  }
}

async function readItem(client: Client, id: string): Promise<Item | undefined> {
  try {
    const res = unwrap(await client.GET("/items/{itemId}", { params: { path: { itemId: id } } }));
    return res.item;
  } catch (e) {
    if (e instanceof MeadowboardProblem && e.status === 404) return undefined;
    throw e;
  }
}

/** Whether a link is in use or may still be. */
function isLive(link: Link): link is Link & { state: "linked" | "pending" } {
  return link.state === "linked" || link.state === "pending";
}

/**
 * Whether a link waits for the approval of a requestLink. A pending link that
 * proposes a new item has a proposed state.
 */
function isRequested(link: Link): boolean {
  return link.state === "pending" && !link.proposed;
}

function isTransientProblem(e: unknown): boolean {
  return e instanceof MeadowboardProblem && (e.status === 429 || e.status >= 500);
}

function check(result: MutationResult, what: string): void {
  if (result.status === "applied" || result.status === "proposed") return;
  const reason = "reason_key" in result && result.reason_key ? `: ${result.reason_key}` : "";
  throw new Error(`extsync: ${what}: mutation ${result.status}${reason}`);
}

function toState(s: State): State {
  return { title: s.title, body: s.body, closed: s.closed, notPlanned: s.notPlanned };
}

function sameState(a: State, b: State): boolean {
  return fields.every((f) => get(a, f) === get(b, f));
}

/** One field of a state as a comparable string. */
function get(s: State, f: Field): string {
  switch (f) {
    case "title":
      return s.title;
    case "body":
      return s.body;
    case "closed":
      return !s.closed ? "open" : s.notPlanned ? "not_planned" : "completed";
  }
}

function set(dst: State, f: Field, from: State): void {
  switch (f) {
    case "title":
      dst.title = from.title;
      break;
    case "body":
      dst.body = from.body;
      break;
    case "closed":
      dst.closed = from.closed;
      dst.notPlanned = from.closed && from.notPlanned;
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

import type { Client } from "../client.js";
import { MeadowboardProblem, unwrap } from "../errors.js";
import type { components } from "../gen/schema.js";
import { propose } from "../mutations/propose.js";
import { uuidv7 } from "../mutations/uuidv7.js";
import { closingRefs, refs } from "./refs.js";

type Item = components["schemas"]["Item"];

/** What kind of thing names an item. */
export type Kind = "pull_request" | "branch" | "commit";

/** A pull request, branch or commit that names an item. */
export interface Link {
  itemId: string;
  kind: Kind;
  repository: string;
  /** The pull request number, the branch name or the commit SHA. */
  ref: string;
  url: string;
  title: string;
  /** `open`, `merged` or `closed` for pull requests, and empty otherwise. */
  state: string;
  updatedAt: Date;
}

/** Keeps links. Use durable storage in production. */
export interface Store {
  /** Adds the link, or replaces the one with the same item, kind, repository and ref. */
  putDevLink(link: Link): Promise<void>;
  devLinks(itemId: string): Promise<Link[]>;
  /**
   * The links of one pull request. With it, a pull request linked with
   * {@link Linker.linkPullRequest} stays up to date although it doesn't name
   * the item.
   */
  pullRequestLinks?(repository: string, number: string): Promise<Link[]>;
}

/** Writes the text the Linker puts on proposals. */
export interface Messages {
  /** Says that a merged pull request closes the item. */
  mergedRationale(pr: Link): string;
}

/** A pull request as the forge reported it. */
export interface PullRequestEvent {
  repository: string;
  number: number;
  url: string;
  title: string;
  body?: string;
  branch?: string;
  state: "open" | "merged" | "closed";
  updatedAt?: Date;
}

/** A pushed commit. */
export interface CommitEvent {
  repository: string;
  sha: string;
  url: string;
  message: string;
  time?: Date;
}

/** Receives proposals the server didn't take. Defaults to the console. */
export interface Logger {
  warn(message: string, data: Record<string, unknown>): void;
}

export interface LinkerOptions {
  client: Client;
  store: Store;
  messages: Messages;
  logger?: Logger;
  /** Makes proposal ids. Defaults to {@link uuidv7}. */
  newId?: () => string;
}

/**
 * Records which pull requests, branches and commits on a code forge, such
 * as GitHub or Forgejo, name which items, as `MDW-12` does in a branch
 * name, a commit message or a pull request title.
 *
 * Report what the forge tells you, usually from verified webhooks. Each
 * reference is resolved through the public API, so only items the app may
 * see are linked. When a merged pull request says it closes an item
 * ("Fixes MDW-12"), the Linker proposes moving the item to done, with the
 * pull request as evidence. The token needs `items:read`, `projects:read`
 * and `items:propose`.
 *
 * Calls run one at a time, in the order they were made.
 */
export class Linker {
  readonly #o: LinkerOptions;
  /** References that name no item the app can see. */
  readonly #misses = new Set<string>();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: LinkerOptions) {
    this.#o = options;
  }

  /** Records a pull request event. */
  pullRequest(pr: PullRequestEvent): Promise<void> {
    return this.#serial(async () => {
      const link = pullRequestLink(pr);
      const body = pr.body ?? "";
      const closing = closingRefs(`${pr.title}\n${body}`);
      for (const ref of refs(`${pr.title}\n${pr.branch ?? ""}\n${body}`)) {
        const item = await this.#item(ref);
        if (!item) continue;
        const l = { ...link, itemId: item.id };
        await this.#o.store.putDevLink(l);
        if (pr.state === "merged" && closing.includes(ref)) await this.#proposeDone(item, l);
      }
      const { store } = this.#o;
      for (const old of (await store.pullRequestLinks?.(link.repository, link.ref)) ?? []) {
        await store.putDevLink({ ...link, itemId: old.itemId });
      }
    });
  }

  /**
   * Links a pull request with an item it doesn't name. Check first that
   * whoever asks may see the item. It never proposes a change of the item.
   */
  linkPullRequest(itemId: string, pr: PullRequestEvent): Promise<void> {
    return this.#serial(() => this.#o.store.putDevLink({ ...pullRequestLink(pr), itemId }));
  }

  /** Records a new branch. */
  branchCreated(repository: string, branch: string, url: string, at: Date = new Date()): Promise<void> {
    return this.#serial(() =>
      this.#put(refs(branch), { kind: "branch", repository, ref: branch, url, title: branch, state: "", updatedAt: at }),
    );
  }

  /** Records pushed commits. */
  commits(commits: readonly CommitEvent[]): Promise<void> {
    return this.#serial(async () => {
      for (const c of commits) {
        const title = c.message.split("\n", 1)[0] ?? "";
        await this.#put(refs(c.message), {
          kind: "commit",
          repository: c.repository,
          ref: c.sha,
          url: c.url,
          title,
          state: "",
          updatedAt: c.time ?? new Date(),
        });
      }
    });
  }

  #serial(fn: () => Promise<void>): Promise<void> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #put(found: string[], link: Omit<Link, "itemId">): Promise<void> {
    for (const ref of found) {
      const item = await this.#item(ref);
      if (item) await this.#o.store.putDevLink({ ...link, itemId: item.id });
    }
  }

  /**
   * Resolves a reference. Only misses are cached, for the life of the
   * Linker: a reference keeps naming the same item, but the item changes.
   */
  async #item(ref: string): Promise<Item | undefined> {
    if (this.#misses.has(ref)) return undefined;
    try {
      const res = unwrap(await this.#o.client.GET("/item-refs/{ref}", { params: { path: { ref } } }));
      return res.item;
    } catch (e) {
      if (e instanceof MeadowboardProblem && e.status === 404) {
        this.#misses.add(ref);
        return undefined;
      }
      throw e;
    }
  }

  async #proposeDone(item: Item, pr: Link): Promise<void> {
    const res = unwrap(
      await this.#o.client.GET("/projects/{projectId}", { params: { path: { projectId: item.project_id } } }),
    );
    const statuses = [...res.statuses].sort((a, b) => a.position - b.position);
    const current = statuses.find((s) => s.id === item.status_id);
    if (current && (current.category === "done" || current.category === "cancelled")) return;
    const done = statuses.find((s) => s.category === "done");
    if (!done) return;
    const result = await propose(
      this.#o.client,
      "setStatus",
      { item_id: item.id, status_id: done.id },
      {
        proposalId: (this.#o.newId ?? uuidv7)(),
        rationale: this.#o.messages.mergedRationale(pr),
        baseItemVersion: item.version,
        evidence: { pull_requests: [{ url: pr.url, title: pr.title, state: "merged" }] },
      },
    );
    if (result.status !== "proposed" && result.status !== "applied") {
      (this.#o.logger ?? console).warn("devlinks: proposal not made", { item: item.id, status: result.status });
    }
  }
}

function pullRequestLink(pr: PullRequestEvent): Omit<Link, "itemId"> {
  return {
    kind: "pull_request",
    repository: pr.repository,
    ref: String(pr.number),
    url: pr.url,
    title: pr.title,
    state: pr.state,
    updatedAt: pr.updatedAt ?? new Date(),
  };
}

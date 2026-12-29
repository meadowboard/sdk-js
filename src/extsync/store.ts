import type { State } from "./tracker.js";

/**
 * Where a link between an item and an issue stands.
 *
 * - `pending`: the issue was proposed as a new item, or `requestLink` asked to link it with an existing one, and a person hasn't decided yet.
 * - `linked`: the item and the issue are kept in sync.
 * - `rejected`: a person rejected the proposed item. The issue is not proposed again.
 * - `unlinked`: the item was deleted or the app can no longer see it. The issue is left as it is.
 */
export type LinkState = "pending" | "linked" | "rejected" | "unlinked";

/** A part of {@link State} that is proposed and synced on its own. `closed` covers `closed` and `notPlanned` together. */
export type Field = "title" | "body" | "closed";

/** Every {@link Field}. */
export const fields: readonly Field[] = ["title", "body", "closed"];

/** An open proposal the Syncer made for a link. */
export interface Proposal {
  id: string;
  fields: Field[];
}

/** Connects one item with one issue. */
export interface Link {
  itemId: string;
  projectId: string;
  issueKey: string;
  issueUrl: string;
  state: LinkState;
  /** The last state both sides agreed on. */
  synced: State;
  /**
   * The issue's state as last proposed, so the same change isn't proposed
   * twice. Undefined for a pending link that `requestLink` made.
   */
  proposed?: State | undefined;
  /** The Syncer's open proposals for this link. */
  proposals: Proposal[];
}

/**
 * Keeps the Syncer's state. Lookups resolve to undefined when nothing
 * matches. The Syncer calls a Store for one change at a time.
 */
export interface Store {
  linkByItem(itemId: string): Promise<Link | undefined>;
  linkByIssue(key: string): Promise<Link | undefined>;
  linkByProposal(proposalId: string): Promise<Link | undefined>;
  projectLinks(projectId: string): Promise<Link[]>;
  /** Inserts or replaces the link of `link.itemId`. An item has at most one link and an issue at most one. */
  putLink(link: Link): Promise<void>;
  /** Record comments already copied, by a key the Syncer chooses. */
  seenComment(key: string): Promise<boolean>;
  markComment(key: string): Promise<void>;
  /** The event feed's position. */
  cursor(): Promise<number>;
  setCursor(seq: number): Promise<void>;
}

/** Returns a deep copy of a link, so callers never share state with a store. */
export function copyLink(l: Link): Link {
  return {
    ...l,
    synced: { ...l.synced },
    proposed: l.proposed ? { ...l.proposed } : undefined,
    proposals: l.proposals.map((p) => ({ id: p.id, fields: [...p.fields] })),
  };
}

/**
 * A {@link Store} in memory, for tests and trying things out. It forgets
 * everything when the process ends.
 */
export class MemoryStore implements Store {
  readonly #links = new Map<string, Link>();
  readonly #comments = new Set<string>();
  #cursor = 0;

  #find(match: (l: Link) => boolean): Link | undefined {
    for (const l of this.#links.values()) {
      if (match(l)) return copyLink(l);
    }
    return undefined;
  }

  async linkByItem(itemId: string) {
    return this.#find((l) => l.itemId === itemId);
  }

  async linkByIssue(key: string) {
    return this.#find((l) => l.issueKey === key);
  }

  async linkByProposal(id: string) {
    return this.#find((l) => l.proposals.some((p) => p.id === id));
  }

  async projectLinks(projectId: string) {
    return [...this.#links.values()].filter((l) => l.projectId === projectId).map(copyLink);
  }

  async putLink(link: Link) {
    for (const [id, other] of this.#links) {
      if (other.issueKey === link.issueKey && id !== link.itemId) this.#links.delete(id);
    }
    this.#links.set(link.itemId, copyLink(link));
  }

  async seenComment(key: string) {
    return this.#comments.has(key);
  }

  async markComment(key: string) {
    this.#comments.add(key);
  }

  async cursor() {
    return this.#cursor;
  }

  async setCursor(seq: number) {
    this.#cursor = seq;
  }
}

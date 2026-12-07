/** What the {@link Syncer} keeps equal on both sides. */
export interface State {
  title: string;
  /** Markdown. */
  body: string;
  closed: boolean;
  /**
   * Closed without being done (a cancelled item). False while the issue is
   * open.
   */
  notPlanned: boolean;
}

/** An issue in the tracker. */
export interface Issue extends State {
  /** Identifies the issue in the tracker and never changes, e.g. `owner/repo#12`. */
  key: string;
  /** The repository or project that holds the issue. Routes map containers to Meadowboard projects. */
  container: string;
  /** The issue's web page. */
  url: string;
  /** When the issue last changed in the tracker. */
  updatedAt: Date;
}

/** A comment on an issue in the tracker. */
export interface Comment {
  /** Identifies the comment in the tracker. */
  key: string;
  issueKey: string;
  /** The name to show for the person who wrote it. */
  author: string;
  /** Markdown. */
  body: string;
  url?: string;
  /** True for a comment the app wrote itself, which is never copied back. */
  mine?: boolean;
}

/**
 * The external tracker's API. Implementations throw {@link IssueNotFoundError}
 * for an issue that doesn't exist or can't be seen, and
 * {@link TemporaryError} for failures worth retrying (rate limits, timeouts,
 * 5xx).
 */
export interface Tracker {
  /** Reads an issue's current state. */
  issue(key: string): Promise<Issue>;
  /** Creates an issue in a container. */
  createIssue(container: string, state: State): Promise<Issue>;
  /** Sets an issue's state and returns the updated issue. */
  updateIssue(key: string, state: State): Promise<Issue>;
  /** Adds a comment and returns its key. */
  addComment(issueKey: string, body: string): Promise<string>;
}

/** The issue doesn't exist or the app can't see it. */
export class IssueNotFoundError extends Error {
  constructor(readonly key: string) {
    super(`extsync: issue ${key} not found`);
    this.name = "IssueNotFoundError";
  }
}

/** A failure worth retrying, after `retryAfterMs` if it is set. */
export class TemporaryError extends Error {
  constructor(
    cause: unknown,
    readonly retryAfterMs?: number,
  ) {
    super(`temporary: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = "TemporaryError";
  }
}

/**
 * Writes the text the Syncer puts on either side, in the app's language.
 * Each returns Markdown.
 */
export interface Messages {
  /** A Meadowboard comment as posted to the issue. */
  commentToTracker(author: string, body: string): string;
  /** A tracker comment as added to the item. */
  commentFromTracker(comment: Comment): string;
  /** Tells the reviewer of a proposal that the change was made in the tracker. */
  rationale(issue: Issue): string;
}

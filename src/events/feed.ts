import type { Client } from "../client.js";
import { MeadowboardProblem, retryDelay, unwrap } from "../errors.js";
import type { components } from "../gen/schema.js";

/** One entry of the event feed. */
export type Event = components["schemas"]["Event"];

/**
 * Thrown when the server no longer holds events after the cursor (its log
 * was compacted). Re-bootstrap from a sync snapshot and start a new feed from
 * the snapshot's seq.
 */
export class CursorTooOldError extends Error {
  constructor(readonly after: number) {
    super(`events: cursor ${after} too old, re-bootstrap from a snapshot`);
    this.name = "CursorTooOldError";
  }
}

export interface FeedOptions {
  /** The seq of the last event already processed. Defaults to 0. */
  after?: number;
  /** Page size. Defaults to 500. */
  limit?: number;
  /** How long to wait when caught up, in ms. Defaults to 5000. */
  pollIntervalMs?: number;
  /** Cap for the retry backoff on network errors, 429 and 5xx, in ms. Defaults to 60000. */
  maxBackoffMs?: number;
  /** First retry delay in ms. Defaults to 1000. */
  minBackoffMs?: number;
  /** Stops the feed. The pending wait or request is abandoned. */
  signal?: AbortSignal;
}

/**
 * Reads the event feed (`GET /sync/events`) after a cursor, in seq order,
 * retrying transient failures. `feed.cursor` is the seq of the event just
 * yielded. Persist it after you have handled that event and pass it as
 * `after` when you restart; delivery is then at-least-once.
 *
 * ```ts
 * const feed = new EventFeed(mb, { after: await loadCursor() });
 * for await (const ev of feed) {
 *   await handle(ev);
 *   await saveCursor(feed.cursor);
 * }
 * ```
 */
export class EventFeed implements AsyncIterable<Event> {
  #cursor: number;
  readonly #client: Client;
  readonly #limit: number;
  readonly #pollIntervalMs: number;
  readonly #minBackoffMs: number;
  readonly #maxBackoffMs: number;
  readonly #signal: AbortSignal | undefined;

  constructor(client: Client, options: FeedOptions = {}) {
    this.#client = client;
    this.#cursor = options.after ?? 0;
    this.#limit = options.limit ?? 500;
    this.#pollIntervalMs = options.pollIntervalMs ?? 5000;
    this.#minBackoffMs = options.minBackoffMs ?? 1000;
    this.#maxBackoffMs = options.maxBackoffMs ?? 60_000;
    this.#signal = options.signal;
  }

  /** The seq of the last event yielded (or skipped as invisible). */
  get cursor(): number {
    return this.#cursor;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<Event> {
    let backoff = this.#minBackoffMs;
    for (;;) {
      this.#signal?.throwIfAborted();
      let page: { events?: Event[]; next_after?: number };
      try {
        page = await this.#fetch();
      } catch (e) {
        if (!isTransient(e) || this.#signal?.aborted) throw e;
        await sleep(retryDelay(e, backoff, this.#maxBackoffMs), this.#signal);
        backoff = Math.min(backoff * 2, this.#maxBackoffMs);
        continue;
      }
      backoff = this.#minBackoffMs;

      const events = page.events ?? [];
      for (const ev of events) {
        if (ev.seq <= this.#cursor) continue; // already handled
        this.#cursor = ev.seq;
        yield ev;
      }
      // The server may skip seqs the caller can't see.
      if (page.next_after !== undefined && page.next_after > this.#cursor) {
        this.#cursor = page.next_after;
      }
      if (events.length < this.#limit) {
        await sleep(this.#pollIntervalMs, this.#signal);
      }
    }
  }

  async #fetch() {
    const after = this.#cursor;
    let result;
    try {
      result = await this.#client.GET("/sync/events", {
        params: { query: { after, limit: this.#limit } },
        ...(this.#signal ? { signal: this.#signal } : {}),
      });
    } catch (e) {
      if (this.#signal?.aborted) throw e;
      throw new NetworkError(e);
    }
    if (result.response.status === 410) throw new CursorTooOldError(after);
    return unwrap(result);
  }
}

class NetworkError extends Error {
  constructor(cause: unknown) {
    super("events: network error", { cause });
    this.name = "NetworkError";
  }
}

function isTransient(e: unknown): boolean {
  if (e instanceof NetworkError) return true;
  return e instanceof MeadowboardProblem && (e.status === 429 || e.status >= 500);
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
